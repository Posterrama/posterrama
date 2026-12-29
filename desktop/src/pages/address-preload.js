/** The page itself can only ask for the address and copy it. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posterrama', {
    address: () => ipcRenderer.invoke('address'),
    copy: () => ipcRenderer.invoke('copy-address'),
});
