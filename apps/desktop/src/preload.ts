import { contextBridge, ipcRenderer } from 'electron';

// No arguments cross the bridge: the page cannot choose a URL, a path or a command.
const call = (channel: string) => () => ipcRenderer.invoke(channel) as Promise<string | void>; // openDataFolder answers with the OS's error text, '' when it opened

contextBridge.exposeInMainWorld('jobHunt', {
  restart: call('jobHunt:restart'),
  copyDiagnostics: call('jobHunt:copyDiagnostics'),
  openDataFolder: call('jobHunt:openDataFolder'),
  quit: call('jobHunt:quit'),
});
