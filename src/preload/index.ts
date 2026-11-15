import { contextBridge, ipcRenderer } from 'electron'
import type { AppState, HubApi } from '../shared/types'

const api: HubApi = {
  getState: () => ipcRenderer.invoke('hub:getState'),
  syncNow: () => ipcRenderer.invoke('hub:syncNow'),
  setDone: (id, done) => ipcRenderer.invoke('hub:setDone', id, done),
  markRead: (ids) => ipcRenderer.invoke('hub:markRead', ids),
  addTodo: (todo) => ipcRenderer.invoke('hub:addTodo', todo),
  deleteTodo: (id) => ipcRenderer.invoke('hub:deleteTodo', id),
  updateSettings: (patch) => ipcRenderer.invoke('hub:updateSettings', patch),
  clearSampleData: () => ipcRenderer.invoke('hub:clearSampleData'),
  loadSampleData: () => ipcRenderer.invoke('hub:loadSampleData'),
  openExternal: (url) => ipcRenderer.invoke('hub:openExternal', url),
  testNotification: () => ipcRenderer.invoke('hub:testNotification'),
  connect: (id) => ipcRenderer.invoke('hub:connect', id),
  loginLmsWithCredentials: (username, password) => ipcRenderer.invoke('hub:loginLmsWithCredentials', username, password),
  disconnect: (id) => ipcRenderer.invoke('hub:disconnect', id),
  setLmsCalendarLink: (url) => ipcRenderer.invoke('hub:setLmsCalendarLink', url),
  onStateChanged: (cb) => {
    const handler = (_e: unknown, state: AppState) => cb(state)
    ipcRenderer.on('state-changed', handler)
    return () => ipcRenderer.removeListener('state-changed', handler)
  }
}

contextBridge.exposeInMainWorld('hub', api)
contextBridge.exposeInMainWorld('hubNav', {
  onNavigate: (cb: (route: string) => void) => {
    const handler = (_e: unknown, route: string) => cb(route)
    ipcRenderer.on('navigate', handler)
    return () => ipcRenderer.removeListener('navigate', handler)
  }
})
