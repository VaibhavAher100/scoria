/**
 * Terminal settings type definitions
 * Includes all terminal-related configuration options
 */

/** Feature visibility settings (per UI surface) */
export interface VisibilityConfig {
  /** Whether the feature is enabled (master switch) */
  enabled: boolean;
  /** Whether to show in the command palette */
  showInCommandPalette: boolean;
  /** Whether to show an icon in the ribbon */
  showInRibbon: boolean;
  /** Whether to show in new tabs */
  showInNewTab: boolean;
  /** Whether to show in the status bar */
  showInStatusBar: boolean;
}

/** Terminal programs that can be launched from the shell selector when installed */
export type TerminalShellType = 'tmux';

/** Shell types supported on Windows */
export type WindowsShellType = 'cmd' | 'powershell' | 'pwsh' | 'wsl' | 'gitbash' | TerminalShellType | 'custom';

/** Shell types supported on Unix platforms (macOS/Linux) */
export type UnixShellType = 'bash' | 'zsh' | TerminalShellType | 'custom';

/** Union of all shell types */
export type ShellType = WindowsShellType | UnixShellType;

/**
 * Platform-specific shell configuration
 */
export interface PlatformShellConfig {
  windows: WindowsShellType;
  darwin: UnixShellType;  // macOS
  linux: UnixShellType;
}

/**
 * Platform-specific custom shell paths
 */
export interface PlatformCustomShellPaths {
  windows: string;
  darwin: string;
  linux: string;
}

/**
 * Terminal settings interface
 */
export interface TerminalSettings {
  // Default shell program type for each platform (stored separately)
  platformShells: PlatformShellConfig;

  // Custom shell path for each platform (stored separately)
  platformCustomShellPaths: PlatformCustomShellPaths;

  // Default launch arguments
  shellArgs: string[];

  // Startup directory settings
  autoEnterVaultDirectory: boolean; // Automatically enter the project directory when opening a terminal

  // New instance behavior: replace tab, new tab, new window, horizontal/vertical split, or left/right tab or split
  newInstanceBehavior: 'replaceTab' | 'newTab' | 'newLeftTab' | 'newLeftSplit' |
    'newRightTab' | 'newRightSplit' | 'newHorizontalSplit' | 'newVerticalSplit' | 'newWindow';

  // Create new instances near existing terminals
  createInstanceNearExistingOnes: boolean;

  // Focus new instances: whether to automatically switch to the tab when creating a new terminal
  focusNewInstance: boolean;

  // Lock new instances: whether newly created terminal tabs are locked by default
  lockNewInstance: boolean;

  // Terminal appearance settings
  fontSize: number;
  fontFamily: string;
  cursorStyle: 'block' | 'underline' | 'bar';
  cursorBlink: boolean;
  minimumContrastRatio: number;  // xterm.js minimumContrastRatio, 1 = off
  copyOnSelect: boolean;       // Auto-copy selected text to the clipboard on selection
  closeTabOnExit: boolean;     // Close the tab when its shell exits with code 0
  reopenClosedTerminalSeconds: number;  // Keep a closed tab's shell running this long, 0 = off
  startupCommand: string;      // Typed into each new tab's shell (not on reattach)
  shellIntegration: boolean;   // Make PowerShell, bash and zsh emit OSC 133 command marks
  wikilinkAutocomplete: boolean;  // Show a [[ note picker in the terminal (opt-in)
  wikilinkInsertMode: 'wikilink' | 'vault-path' | 'absolute-path';  // What [[ inserts

  // Theme settings
  useObsidianTheme: boolean;      // Whether to use Obsidian theme colors
  backgroundColor?: string;        // Custom background color
  foregroundColor?: string;        // Custom foreground color

  // Background image settings
  backgroundImage?: string;        // Background image URL
  backgroundImageOpacity?: number; // Background image opacity (0-1.0)
  backgroundImageSize?: 'cover' | 'contain' | 'auto'; // Background image size
  backgroundImagePosition?: string; // Background image position
  
  // Frosted glass effect
  enableBlur?: boolean;            // Whether to enable the frosted glass effect
  blurAmount?: number;             // Frosted glass blur amount (0-20px)

  // Text opacity
  textOpacity?: number;            // Text opacity (0-1.0)

  // Renderer type: Canvas (recommended), WebGL (high performance)
  // Note: The DOM renderer is deprecated and is no longer provided due to issues such as cursor positioning
  preferredRenderer: 'canvas' | 'webgl';

  // Scrollback buffer size (in lines)
  scrollback: number;


  // Feature visibility settings
  visibility: VisibilityConfig;

  // Server connection settings
  serverConnection: ServerConnectionSettings;

  // Preset scripts
  presetScripts: PresetScript[];

  // When true, hide AI launchers whose underlying CLI was not found on PATH.
  // Default false so a fresh install still shows install guidance for every
  // built-in launcher; experienced users can flip this to declutter their menu.
  hideUnavailableAiLaunchers: boolean;

  // When true, Scoria queries the npm registry / GitHub Releases API to find
  // out whether a newer version of each AI launcher CLI is available.
  // Default false because it introduces outbound traffic that the README
  // and AGENTS.md disclose only when the user opts in.
  checkAiLauncherUpdates: boolean;

  // Latest version whose changelog modal has already been shown
  lastSeenChangelogVersion: string;

  // Debug settings
  enableDebugLog: boolean;
}

/**
 * Workflow action type
 */
export type PresetWorkflowActionType = 'terminal-command' | 'obsidian-command' | 'open-external';

// The native binary is only ever downloaded from our own GitHub release host.
// The former 'cloudflare-r2' source pointed at a third-party host we do not
// control and has been removed; any persisted value is coerced on load.
export type BinaryDownloadSource = 'github-release';

/**
 * Workflow action definition
 */
export interface PresetWorkflowAction {
  id: string;
  type: PresetWorkflowActionType;
  value: string;
  enabled: boolean;
  note: string;
}

/**
 * Preset workflow definition
 */
export interface PresetScript {
  id: string;
  /** Source ID of the workflow marketplace template (present only for marketplace imports) */
  sourceTemplateId?: string;
  name: string;
  icon: string;
  actions: PresetWorkflowAction[];
  terminalTitle: string;
  showInStatusBar: boolean;
  autoOpenTerminal: boolean;
  runInNewTerminal: boolean;
}

/**
 * Server connection settings
 */
export interface ServerConnectionSettings {
  binaryDownloadSource: BinaryDownloadSource;
  offlineMode: boolean;

  // When true (default), the native server daemon is left running when the
  // plugin unloads so terminal sessions survive an Obsidian reload; a reloaded
  // plugin re-discovers and reattaches to it. When false, the daemon is killed
  // on unload (old behavior). Obsidian cannot distinguish a reload from a
  // disable, so the default keeps sessions; an abandoned daemon self-cleans via
  // the orphan timeout. Use the "Stop terminal server" command to stop it now.
  keepServerAliveOnUnload: boolean;
}

/**
 * Default server connection settings
 */
export const DEFAULT_SERVER_CONNECTION_SETTINGS: ServerConnectionSettings = {
  binaryDownloadSource: 'github-release',
  offlineMode: false,
  keepServerAliveOnUnload: true,
};

/**
 * Default preset scripts
 */
export const CODEX_LAUNCH_COMMAND =
  'codex';

export const OPENCODE_LAUNCH_COMMAND =
  'opencode';

const CONTEXT_AWARE_PRESET_SCRIPT_IDS = new Set(['claude-code', 'codex', 'opencode']);

export function isContextAwarePresetScript(script: Pick<PresetScript, 'id'>): boolean {
  return CONTEXT_AWARE_PRESET_SCRIPT_IDS.has(script.id);
}

export const DEFAULT_PRESET_SCRIPTS: PresetScript[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    icon: 'claude',
    actions: [
      {
        id: 'action-claude-code',
        type: 'terminal-command',
        value: 'claude',
        enabled: true,
        note: '',
      },
    ],
    terminalTitle: 'Claude Code',
    showInStatusBar: true,
    autoOpenTerminal: true,
    runInNewTerminal: false,
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    icon: 'openai',
    actions: [
      {
        id: 'action-codex',
        type: 'terminal-command',
        value: CODEX_LAUNCH_COMMAND,
        enabled: true,
        note: 'Launch Codex with Obsidian context',
      },
    ],
    terminalTitle: 'Codex',
    showInStatusBar: true,
    autoOpenTerminal: true,
    runInNewTerminal: false,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    icon: 'opencode',
    actions: [
      {
        id: 'action-opencode',
        type: 'terminal-command',
        value: OPENCODE_LAUNCH_COMMAND,
        enabled: true,
        note: 'Launch OpenCode with Obsidian context',
      },
    ],
    terminalTitle: 'OpenCode',
    showInStatusBar: true,
    autoOpenTerminal: true,
    runInNewTerminal: false,
  },
];

/**
 * Default platform shell configuration
 */
export const DEFAULT_PLATFORM_SHELLS: PlatformShellConfig = {
  windows: 'cmd',
  darwin: 'zsh',
  linux: 'bash'
};

/**
 * Default platform custom shell paths
 */
export const DEFAULT_PLATFORM_CUSTOM_SHELL_PATHS: PlatformCustomShellPaths = {
  windows: '',
  darwin: '',
  linux: ''
};

/**
 * Get the shell type for the current platform
 */
export function getCurrentPlatformShell(settings: TerminalSettings): ShellType {
  const platform = process.platform;
  if (platform === 'win32') {
    return settings.platformShells.windows;
  } else if (platform === 'darwin') {
    return settings.platformShells.darwin;
  } else {
    return settings.platformShells.linux;
  }
}

/**
 * Set the shell type for the current platform
 */
export function setCurrentPlatformShell(settings: TerminalSettings, shellType: ShellType): void {
  const platform = process.platform;
  if (platform === 'win32') {
    settings.platformShells.windows = shellType as WindowsShellType;
  } else if (platform === 'darwin') {
    settings.platformShells.darwin = shellType as UnixShellType;
  } else {
    settings.platformShells.linux = shellType as UnixShellType;
  }
}

/**
 * Get the custom shell path for the current platform
 */
export function getCurrentPlatformCustomShellPath(settings: TerminalSettings): string {
  const platform = process.platform;
  if (platform === 'win32') {
    return settings.platformCustomShellPaths.windows;
  } else if (platform === 'darwin') {
    return settings.platformCustomShellPaths.darwin;
  } else {
    return settings.platformCustomShellPaths.linux;
  }
}

/**
 * Set the custom shell path for the current platform
 */
export function setCurrentPlatformCustomShellPath(
  settings: TerminalSettings,
  path: string
): void {
  const platform = process.platform;
  if (platform === 'win32') {
    settings.platformCustomShellPaths.windows = path;
  } else if (platform === 'darwin') {
    settings.platformCustomShellPaths.darwin = path;
  } else {
    settings.platformCustomShellPaths.linux = path;
  }
}

/**
 * Default terminal settings
 */
export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  platformShells: { ...DEFAULT_PLATFORM_SHELLS },
  platformCustomShellPaths: { ...DEFAULT_PLATFORM_CUSTOM_SHELL_PATHS },
  shellArgs: [],
  autoEnterVaultDirectory: true,
  newInstanceBehavior: 'newHorizontalSplit',
  createInstanceNearExistingOnes: true,
  focusNewInstance: true,
  lockNewInstance: false,
  fontSize: 14,
  fontFamily: 'Consolas, "Courier New", monospace',
  cursorStyle: 'block',
  cursorBlink: true,
  minimumContrastRatio: 1,
  copyOnSelect: true,
  closeTabOnExit: false,
  reopenClosedTerminalSeconds: 30,
  startupCommand: '',
  shellIntegration: true,
  wikilinkAutocomplete: false,
  wikilinkInsertMode: 'wikilink',
  useObsidianTheme: true,
  preferredRenderer: 'canvas',
  scrollback: 1000,
  backgroundImageOpacity: 0.5,
  backgroundImageSize: 'cover',
  backgroundImagePosition: 'center',
  enableBlur: false,
  blurAmount: 10,
  textOpacity: 1.0,
  visibility: {
    enabled: true,
    showInCommandPalette: true,
    showInRibbon: true,
    showInNewTab: true,
    showInStatusBar: false,
  },
  serverConnection: { ...DEFAULT_SERVER_CONNECTION_SETTINGS },
  presetScripts: [...DEFAULT_PRESET_SCRIPTS],
  hideUnavailableAiLaunchers: false,
  checkAiLauncherUpdates: true,
  lastSeenChangelogVersion: '',
  enableDebugLog: false,
};
