import path from 'node:path';

export const BACKGROUND_ARGUMENT = '--background';

/** Register only the current user's application, never an unpacking temp executable. */
export function createLoginStartup({
  app,
  platform = process.platform,
  execPath = process.execPath,
  portableExecutable = process.env.PORTABLE_EXECUTABLE_FILE,
  disabled = false,
}) {
  const executable = portableExecutable || execPath;
  const supported = Boolean(
    !disabled && platform === 'win32' && app.isPackaged && path.win32.isAbsolute(executable),
  );
  const options = { path: executable, args: [BACKGROUND_ARGUMENT] };
  let lastError = '';

  function getStatus() {
    if (!supported) return { supported: false, enabled: false, error: lastError };
    try {
      const value = app.getLoginItemSettings(options);
      return {
        supported: true,
        enabled: Boolean(value.openAtLogin && value.executableWillLaunchAtLogin !== false),
        error: lastError,
      };
    } catch (error) {
      return { supported: true, enabled: false, error: error.message || String(error) };
    }
  }

  function setEnabled(enabled) {
    if (!supported) throw new Error('Windows startup is available in the packaged Windows app.');
    try {
      // Electron's getter reads the AppUserModelID entry. Use that same default
      // in the setter rather than a custom registry name the getter cannot see.
      app.setLoginItemSettings({ ...options, openAtLogin: enabled === true });
      lastError = '';
      const status = getStatus();
      if (status.error || status.enabled !== (enabled === true))
        throw new Error(status.error || 'Windows did not apply the startup preference.');
      return status;
    } catch (error) {
      lastError = error.message || String(error);
      throw error;
    }
  }

  // Reading does not overwrite a choice made in Windows Startup Apps/Task Manager.
  return { getStatus, setEnabled };
}
