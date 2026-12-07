/**
 * TerminalService - terminal service built on the unified Rust server
 * 
 * Responsibilities:
 * 1. Use ServerManager to manage the unified server
 * 2. Manage all terminal instances
 * 3. Handle server crashes and automatic restarts
 * 

 */

import type { App} from 'obsidian';
import { Notice } from 'obsidian';
import type { ShellType, TerminalSettings} from '@/settings/settings';
import {
  getCurrentPlatformShell,
  getCurrentPlatformCustomShellPath,
  setCurrentPlatformShell,
} from '@/settings/settings';
import type { TerminalInstance } from './terminalInstance';
import type { AutocompleteEntry } from './wikilinkAutocomplete';
import { debugLog, debugWarn, errorLog } from '@/utils/logger';
import { t } from '@/i18n';
import type { ServerManager } from '@/services/server/serverManager';
import type { PtyClient } from '@/services/server/ptyClient';
import { getSelectableShellTypes } from './shellProfiles';
import { quoteShellArgument, shellQuoteStyleFor, stripShellControlChars } from './terminalPathUtils';
import { decideTerminalClose } from './unloadPolicy';
import { ClosedTerminalStack } from './closedTerminals';
import { buildShellIntegrationLaunch, writeIntegrationFiles } from './shellIntegration';
import type { ShellIntegrationLaunch } from './shellIntegration';

/** How many closed terminals "Reopen closed terminal" can give back. */
const MAX_CLOSED_TERMINALS = 10;

// Preload the TerminalInstance module to avoid dynamic import latency when creating the first terminal
let terminalInstanceModule: typeof import('./terminalInstance') | null = null;
const preloadTerminalInstance = async () => {
  if (!terminalInstanceModule) {
    terminalInstanceModule = await import('./terminalInstance');
  }
  return terminalInstanceModule;
};

export interface DefaultShellOption {
  shellType: ShellType;
  label: string;
  selected: boolean;
}

// Start preloading immediately
void preloadTerminalInstance().catch((error) => {
  errorLog('[TerminalService] 预加载 TerminalInstance 失败:', error);
});

/**
 * TerminalService
 * 
 * Uses ServerManager to manage the unified server instead of managing the PTY server process independently
 */
export class TerminalService {
  private app: App;
  private settings: TerminalSettings;
  private serverManager: ServerManager;
  private getTerminalEnvironment: () => Record<string, string>;
  private saveSettings: () => Promise<void>;
  
  // Terminal instance registry
  private terminals: Map<string, TerminalInstance> = new Map();
  
  // Shutdown state flag
  private isShuttingDown = false;

  // During a plugin unload: keep the daemon sessions (reload/update) or kill
  // them (user disabled the plugin). See unloadPolicy.ts (defect D1).
  private keepSessionsOnUnload = true;

  // Terminals the user closed, still running for the reopen window. They stay
  // in `terminals`, so the server keeps running while one waits here.
  private closedTerminals = new ClosedTerminalStack<TerminalInstance>(MAX_CLOSED_TERMINALS, {
    set: (callback, ms) => window.setTimeout(callback, ms),
    clear: (handle) => window.clearTimeout(handle),
  });

  // createTerminal() calls in progress (not yet in `terminals`).
  private pendingCreates = 0;

  constructor(
    app: App,
    settings: TerminalSettings,
    serverManager: ServerManager,
    getTerminalEnvironment: () => Record<string, string> = () => ({}),
    saveSettings: () => Promise<void> = () => Promise.resolve(),
  ) {
    this.app = app;
    this.settings = settings;
    this.serverManager = serverManager;
    this.getTerminalEnvironment = getTerminalEnvironment;
    this.saveSettings = saveSettings;
    
    // Listen for server events
    this.setupServerEventHandlers();
  }

  /**
   * Set up server event handlers
   */
  private setupServerEventHandlers(): void {
    // Listen for server error events
    this.serverManager.on('server-error', (error) => {
      if (!this.isShuttingDown) {
        errorLog('[TerminalService] 服务器错误:', error);
        this.handleServerCrash();
      }
    });
    
    // Listen for WebSocket disconnect events
    this.serverManager.on('ws-disconnected', () => {
      if (!this.isShuttingDown) {
        debugLog('[TerminalService] WebSocket 断开');
        this.handleWebSocketDisconnected();
      }
    });

    this.serverManager.on('ws-connected', () => {
      if (!this.isShuttingDown) {
        debugLog('[TerminalService] WebSocket 已连接');
        void this.handleWebSocketConnected();
      }
    });
    
    // Listen for successful server starts
    this.serverManager.on('server-started', (port) => {
      debugLog(`[TerminalService] 服务器已启动，端口: ${port}`);
    });
  }

  /**
   * Handle server crashes
   */
  private handleServerCrash(): void {
    // Notify all terminal instances
    this.terminals.forEach(terminal => {
      terminal.handleServerCrash();
    });
  }

  private handleWebSocketDisconnected(): void {
    this.terminals.forEach(terminal => {
      terminal.handleWebSocketDisconnected();
    });
  }

  private async handleWebSocketConnected(): Promise<void> {
    for (const terminal of this.terminals.values()) {
      await terminal.handleWebSocketConnected(this.serverManager);
    }
  }

  /**
   * Ensure the server is running
   * 
   * @returns The server port number
   */
  async ensureServer(): Promise<number> {
    await this.serverManager.ensureServer();
    const port = this.serverManager.getServerPort();
    if (port === null) {
      throw new Error(t('terminalService.serverNotRunning'));
    }
    return port;
  }

  /**
   * Get the PTY client
   */
  getPtyClient(): PtyClient {
    return this.serverManager.pty();
  }

  getDefaultShellOptions(): DefaultShellOption[] {
    const currentShell = getCurrentPlatformShell(this.settings);
    const shellTypes = getSelectableShellTypes(currentShell);
    return shellTypes.map((shellType) => ({
      shellType,
      label: t(`shellOptions.${shellType}`),
      selected: shellType === currentShell,
    }));
  }

  async setDefaultShell(shellType: ShellType): Promise<void> {
    if (getCurrentPlatformShell(this.settings) === shellType) {
      return;
    }

    setCurrentPlatformShell(this.settings, shellType);
    await this.saveSettings();
    new Notice(t('notices.terminal.defaultShellChanged', {
      shell: t(`shellOptions.${shellType}`),
    }));
  }

  /**
   * Create a new terminal instance
   * 
   * @returns The created terminal instance
   * @throws Error if terminal creation fails
   */
  async createTerminal(
    restoreSessionId?: string,
    cwdOverride?: string,
    restoreWin32InputMode?: boolean,
  ): Promise<TerminalInstance> {
    // Obsidian's own "undo close tab" restores the view state of a closed tab,
    // with its session id. That session belongs to a parked terminal: give the
    // parked terminal back, or its timer would later kill the visible shell.
    if (restoreSessionId) {
      // A parked shell that exited is left to expire; the reattach then fails
      // and a fresh shell starts, as before.
      const parked = this.closedTerminals.takeMatch(
        (terminal) => terminal.getSessionId() === restoreSessionId && !terminal.hasShellExited(),
      );
      if (parked) return parked;
    }

    // Counted by destroyTerminal, so a parked timer that ends now does not
    // stop the server under this new terminal.
    this.pendingCreates += 1;
    try {
      // Ensure the server is running
      await this.serverManager.ensureServer();
      
      debugLog('[TerminalService] 创建终端');

      // Use the preloaded module
      const { TerminalInstance } = await preloadTerminalInstance();
      
      // Resolve the working directory. An explicit override (e.g. "open terminal
      // in this folder") wins; otherwise fall back to the vault directory when
      // auto-enter is enabled.
      let cwd: string | undefined;
      if (cwdOverride) {
        cwd = cwdOverride;
        debugLog(`[TerminalService] 使用指定工作目录: ${cwd}`);
      } else if (this.settings.autoEnterVaultDirectory) {
        cwd = this.getVaultPath();
        if (cwd) {
          debugLog(`[TerminalService] 自动进入项目目录: ${cwd}`);
        }
      }
      
      // Handle a custom shell path
      const currentShell = getCurrentPlatformShell(this.settings);
      let shellType: string = currentShell;
      if (currentShell === 'custom') {
        const customPath = getCurrentPlatformCustomShellPath(this.settings);
        if (customPath) {
          shellType = `custom:${customPath}`;
        }
      }
      
      // Get shell startup arguments
      let shellArgs = this.settings.shellArgs.length > 0 ? this.settings.shellArgs : undefined;
      let terminalEnv = this.getTerminalEnvironment();
      const integration = this.prepareShellIntegration(currentShell);
      if (integration) {
        shellArgs = integration.args ?? shellArgs;
        terminalEnv = { ...terminalEnv, ...integration.env };
      }
      
      // Create the terminal instance with the current settings
      const terminal = new TerminalInstance({
        shellType: shellType,
        shellArgs: shellArgs,
        cwd: cwd,
        env: Object.keys(terminalEnv).length > 0 ? terminalEnv : undefined,
        fontSize: this.settings.fontSize,
        fontFamily: this.settings.fontFamily,
        cursorStyle: this.settings.cursorStyle,
        cursorBlink: this.settings.cursorBlink,
        minimumContrastRatio: this.settings.minimumContrastRatio,
        copyOnSelect: this.settings.copyOnSelect,
        startupCommand: this.settings.startupCommand,
        wikilink: {
          isEnabled: () => this.settings.wikilinkAutocomplete,
          listEntries: () => this.listWikilinkEntries(),
          resolveInsertion: (entry, query) => this.resolveWikilinkInsertion(entry, query, currentShell),
        },
        scrollback: this.settings.scrollback,
        preferredRenderer: this.settings.preferredRenderer,
        useObsidianTheme: this.settings.useObsidianTheme,
        backgroundColor: this.settings.backgroundColor,
        foregroundColor: this.settings.foregroundColor,
        backgroundImage: this.settings.backgroundImage,
        backgroundImageOpacity: this.settings.backgroundImageOpacity,
        backgroundImageSize: this.settings.backgroundImageSize,
        backgroundImagePosition: this.settings.backgroundImagePosition,
        enableBlur: this.settings.enableBlur,
        blurAmount: this.settings.blurAmount,
        textOpacity: this.settings.textOpacity,
      });
      
      // Initialize the terminal through ServerManager (reattaching to a restored
      // session id when one survived a reload).
      await terminal.initializeWithServerManager(this.serverManager, restoreSessionId, restoreWin32InputMode);

      this.terminals.set(terminal.id, terminal);
      
      return terminal;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorLog('[TerminalService] 创建终端实例失败:', errorMessage);
      
      new Notice(t('notices.terminal.createFailed', { message: errorMessage }), 5000);

      throw error;
    } finally {
      this.pendingCreates -= 1;
    }
  }

  /**
   * The shell launch change for OSC 133 shell integration, with its script
   * files written. Returns `null` (shell starts as before) when off, not
   * supported for this shell, or when a file cannot be written.
   */
  private prepareShellIntegration(shellType: string): ShellIntegrationLaunch | null {
    const path = window.require('path') as typeof import('path');
    const folder = path.join(this.serverManager.getPluginDir(), 'shell-integration');
    const launch = buildShellIntegrationLaunch({
      enabled: this.settings.shellIntegration,
      shellType,
      platform: process.platform,
      userArgs: this.settings.shellArgs,
      folder,
      userZdotdir: process.env.ZDOTDIR,
    });
    if (!launch?.files) {
      return launch;
    }
    try {
      writeIntegrationFiles(window.require('fs') as typeof import('fs'), path, folder, launch.files);
      return launch;
    } catch (error) {
      errorLog('[TerminalService] Shell integration files could not be written; starting the shell without it:', error);
      return null;
    }
  }

  /**
   * Get the Vault path
   * @returns The absolute Vault path, or undefined if it cannot be resolved
   */
  private getVaultPath(): string | undefined {
    try {
      const adapter = this.app.vault.adapter as { getBasePath?: () => string };
      if (adapter && typeof adapter.getBasePath === 'function') {
        return adapter.getBasePath();
      }
    } catch (error) {
      debugWarn('[TerminalService] 无法获取 Vault 路径:', error);
    }
    return undefined;
  }

  /** Resolve a vault-relative path to an absolute on-disk path. */
  private getAbsolutePath(vaultRelPath: string): string {
    const adapter = this.app.vault.adapter as { getFullPath?: (p: string) => string };
    if (adapter && typeof adapter.getFullPath === 'function') {
      return adapter.getFullPath(vaultRelPath);
    }
    return vaultRelPath;
  }

  /**
   * Snapshot of vault notes (plus unresolved link targets) for the terminal's
   * `[[` autocomplete, pre-sorted by modification time descending.
   */
  private listWikilinkEntries(): AutocompleteEntry[] {
    const entries: AutocompleteEntry[] = [];
    const basenames = new Set<string>();

    for (const file of this.app.vault.getFiles()) {
      entries.push({
        name: file.basename,
        folder: file.parent?.path ?? '',
        path: file.path,
        isFile: true,
        mtime: file.stat.mtime,
      });
      basenames.add(file.basename.toLowerCase());
    }

    const cache = this.app.metadataCache as unknown as {
      unresolvedLinks?: Record<string, Record<string, number>>;
    };
    if (cache.unresolvedLinks) {
      const seen = new Set<string>();
      for (const source of Object.values(cache.unresolvedLinks)) {
        for (const target of Object.keys(source)) {
          const key = target.toLowerCase();
          if (basenames.has(key) || seen.has(key)) continue;
          seen.add(key);
          entries.push({ name: target, folder: '', path: '', isFile: false, mtime: 0 });
        }
      }
    }

    return entries.sort((a, b) => b.mtime - a.mtime);
  }

  /**
   * Build the string written to the shell when a `[[` suggestion is accepted.
   * The `[[` was already echoed, so path modes prefix two DEL chars to erase
   * the brackets. Unresolved entries (no on-disk file) always fall back to the
   * wikilink form.
   */
  private resolveWikilinkInsertion(entry: AutocompleteEntry | null, query: string, shellType: ShellType): string {
    const mode = this.settings.wikilinkInsertMode;

    if (entry && entry.path && (mode === 'vault-path' || mode === 'absolute-path')) {
      const ERASE_BRACKETS = '\x7f\x7f';
      const path = mode === 'absolute-path' ? this.getAbsolutePath(entry.path) : entry.path;
      // Always quote for the active shell. If the shell is unknown or the
      // path cannot be quoted safely, fall back to the wikilink form below.
      const style = shellQuoteStyleFor(shellType);
      const quoted = style ? quoteShellArgument(path, style) : null;
      if (quoted) {
        return `${ERASE_BRACKETS}${quoted}`;
      }
    }

    // Typed input reaches the shell as-is: never forward control characters.
    if (entry) return `${stripShellControlChars(entry.name)}]]`;
    if (query.length > 0) return `${stripShellControlChars(query)}]]`;
    return ']]';
  }

  /**
   * Get a terminal instance
   * 
   * @param id The terminal instance ID
   * @returns The terminal instance, or undefined if it does not exist
   */
  getTerminal(id: string): TerminalInstance | undefined {
    return this.terminals.get(id);
  }

  /**
   * Get all terminal instances
   * 
   * @returns An array of all terminal instances
   */
  getAllTerminals(): TerminalInstance[] {
    return Array.from(this.terminals.values());
  }

  /**
   * Destroy the specified terminal instance
   * 
   * @param id The terminal instance ID
   */
  async destroyTerminal(id: string): Promise<void> {
    const terminal = this.terminals.get(id);
    if (terminal) {
      const decision = decideTerminalClose(
        this.isShuttingDown,
        this.keepSessionsOnUnload,
        this.terminals.size - 1 + this.pendingCreates,
      );
      try {
        terminal.destroy(decision.keepSession);
      } catch (error) {
        errorLog(`[TerminalService] 销毁终端 ${id} 失败:`, error);
      } finally {
        this.terminals.delete(id);

        // Stop the server if the user closed the last terminal
        if (decision.shutdownServer) {
          debugLog('[TerminalService] 最后一个终端已关闭，停止服务器');
          await this.serverManager.shutdown();
        }
      }
    }
  }

  /**
   * Keep a terminal that the user closed, with its shell running, so
   * `takeClosedTerminal` can give it back. When the reopen window ends, the
   * terminal is destroyed like a normal close.
   *
   * @returns false when the caller must destroy the terminal now: an unload is
   *   in progress, the window is 0 (off), or the shell already exited.
   */
  parkClosedTerminal(terminal: TerminalInstance): boolean {
    const seconds = this.settings.reopenClosedTerminalSeconds;
    if (this.isShuttingDown || seconds <= 0 || terminal.hasShellExited() || !this.terminals.has(terminal.id)) {
      return false;
    }
    this.closedTerminals.push(terminal.id, terminal, seconds * 1000, (id) => {
      if (!this.isShuttingDown) {
        void this.destroyTerminal(id);
        return;
      }
      // During an unload, destroyTerminal() would keep the session (keep
      // mode), but no view claims a parked one: kill it.
      try {
        terminal.destroy(false);
      } catch (error) {
        errorLog(`[TerminalService] 销毁终端 ${id} 失败:`, error);
      }
      this.terminals.delete(id);
    });
    return true;
  }

  /** The most recently closed terminal whose shell still runs, or null. */
  takeClosedTerminal(): TerminalInstance | null {
    return this.closedTerminals.takeNewest((terminal) => !terminal.hasShellExited());
  }

  /**
   * Mark the start of a plugin unload (defect D1). Obsidian closes the
   * terminal views before `onunload()` runs, so this must be called from a
   * cleanup that runs before the view type is unregistered. After this call,
   * a view close detaches (keep) or kills (no keep) its session and never
   * stops the server; `shutdown()` owns that.
   */
  beginPluginUnload(keepSessions: boolean): void {
    this.isShuttingDown = true;
    this.keepSessionsOnUnload = keepSessions;
    debugLog(`[TerminalService] 插件卸载开始 (keepSessions=${keepSessions})`);
  }

  /**
   * Destroy all terminal instances
   *
   * @param keepSessions When true, the daemon-side PTY sessions are left alive
   *   (only the local renderers are disposed) so they can be reattached after a
   *   reload (M2 Part B). Default false = kill the shells.
   */
  destroyAllTerminals(keepSessions = false): void {
    const failedTerminals: string[] = [];

    // A closed terminal never outlives an unload: no view would claim it after
    // a reload, so its shell would run until the daemon exits.
    for (const terminal of this.closedTerminals.drain()) {
      try {
        terminal.destroy(false);
      } catch (error) {
        errorLog(`[TerminalService] 销毁终端 ${terminal.id} 失败:`, error);
        failedTerminals.push(terminal.id);
      }
      this.terminals.delete(terminal.id);
    }

    for (const [id, terminal] of this.terminals.entries()) {
      try {
        terminal.destroy(keepSessions);
      } catch (error) {
        errorLog(`[TerminalService] 销毁终端 ${id} 失败:`, error);
        failedTerminals.push(id);
      }
    }

    // Clear the map
    this.terminals.clear();

    // Log a warning if any terminals failed to clean up
    if (failedTerminals.length > 0) {
      debugWarn(`[TerminalService] 以下终端清理失败: ${failedTerminals.join(', ')}`);
    }
  }

  /**
   * Update settings
   * 
   * @param settings The new settings
   */
  updateSettings(settings: TerminalSettings): void {
    this.settings = settings;
  }

  /**
   * Get the server status
   * 
   * @returns Whether the server is currently running
   */
  isServerRunning(): boolean {
    return this.serverManager.isServerRunning();
  }

  /**
   * Get the server port
   * 
   * @returns The server port, or null if the server is not running
   */
  getServerPort(): number | null {
    return this.serverManager.getServerPort();
  }

  /**
   * Get the terminal count
   * 
   * @returns The current number of terminal instances
   */
  getTerminalCount(): number {
    return this.terminals.size;
  }

  /**
   * Shut down the service (called when the plugin unloads).
   *
   * @param keepAlive When true, terminal sessions and the daemon are left
   *   running so they survive an Obsidian reload (M2 Part B); only the local
   *   renderers and the transport are torn down. When false (default), shells
   *   are killed and the daemon is stopped.
   */
  async shutdown(keepAlive = false): Promise<void> {
    this.isShuttingDown = true;
    this.keepSessionsOnUnload = keepAlive;

    debugLog(`[TerminalService] 开始关闭终端服务 (keepAlive=${keepAlive})`);

    // Destroy all terminals (keeping the daemon sessions alive when reload-surviving)
    this.destroyAllTerminals(keepAlive);

    // Stop, or merely detach from, the server.
    if (this.serverManager.isServerRunning()) {
      debugLog('[TerminalService] 停止服务器');
      await this.serverManager.shutdown(!keepAlive);
    }

    debugLog('[TerminalService] 终端服务已关闭');
  }
}
