import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const XINPUT_STATE_BYTES = 16;
const BUTTONS_OFFSET = 4;
const RIGHT_TRIGGER_OFFSET = 7;
const XINPUT_GAMEPAD_BACK = 0x0020;
const ERROR_DEVICE_NOT_CONNECTED = 1167;
const CO_E_NOTINITIALIZED = 0x800401f0;
const RPC_E_CHANGED_MODE = 0x80010106;
const COINIT_APARTMENTTHREADED = 2;

function loadXInput() {
  if (process.platform !== 'win32') throw new Error('XInput is available only on Windows.');
  const windowsRoot = process.env.SystemRoot || process.env.WINDIR;
  if (!windowsRoot || !path.isAbsolute(windowsRoot))
    throw new Error('The Windows system directory is unavailable.');

  const koffi = require('koffi');
  const systemDirectory = path.join(windowsRoot, 'System32');
  const library = koffi.load(path.join(systemDirectory, 'xinput1_4.dll'));
  const getState = library.func(
    'uint32_t __stdcall XInputGetState(uint32_t index, _Out_ void *state)',
  );
  let triedCom = false;
  return (index, state) => {
    const result = getState(index, state);
    if (result !== CO_E_NOTINITIALIZED || triedCom) return result;
    triedCom = true;

    // Some Windows versions need COM on the thread that reads XInput. The
    // Electron UI thread normally already has an apartment.
    const ole32 = koffi.load(path.join(systemDirectory, 'ole32.dll'));
    const initialize = ole32.func(
      'uint32_t __stdcall CoInitializeEx(void *reserved, uint32_t flags)',
    );
    const initialized = initialize(null, COINIT_APARTMENTTHREADED);
    if (initialized === 0 || initialized === 1) {
      const uninitialize = ole32.func('void __stdcall CoUninitialize(void)');
      process.once('exit', () => uninitialize());
    } else if (initialized !== RPC_E_CHANGED_MODE) {
      throw new Error(`Could not initialize Windows controller support (error ${initialized}).`);
    }
    return getState(index, state);
  };
}

/** Read View/Back and the right trigger for one of the four XInput controller slots. */
export function createXInputReader({ getState = loadXInput() } = {}) {
  // DWORD packet number, WORD buttons, two BYTE triggers, four SHORT axes.
  const state = Buffer.alloc(XINPUT_STATE_BYTES);
  return (index) => {
    if (!Number.isInteger(index) || index < 0 || index > 3)
      throw new RangeError('XInput controller index must be between 0 and 3.');

    const result = getState(index, state);
    if (result === ERROR_DEVICE_NOT_CONNECTED) return null;
    if (result !== 0)
      throw new Error(`Could not read XInput controller ${index} (error ${result}).`);
    return {
      backPressed: Boolean(state.readUInt16LE(BUTTONS_OFFSET) & XINPUT_GAMEPAD_BACK),
      rightTrigger: state[RIGHT_TRIGGER_OFFSET],
    };
  };
}
