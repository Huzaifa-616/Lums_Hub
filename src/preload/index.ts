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
  openExternal: (url) => ipcRenderer.invoke('hub:openExternal', url),
  connect: (id) => ipcRenderer.invoke('hub:connect', id),
  loginLmsWithCredentials: (username, password) => ipcRenderer.invoke('hub:loginLmsWithCredentials', username, password),
  loginZambeelWithCredentials: (username, password) => ipcRenderer.invoke('hub:loginZambeelWithCredentials', username, password),
  loginPiazzaWithCredentials: (email, password) => ipcRenderer.invoke('hub:loginPiazzaWithCredentials', email, password),
  reviewProseItem: (itemId, action, patch) => ipcRenderer.invoke('hub:reviewProseItem', itemId, action, patch),
  setGradeStats: (gradeId, stats) => ipcRenderer.invoke('hub:setGradeStats', gradeId, stats),
  disconnect: (id) => ipcRenderer.invoke('hub:disconnect', id),
  addClassSessions: (sessions) => ipcRenderer.invoke('hub:addClassSessions', sessions),
  deleteClassSession: (sessionId) => ipcRenderer.invoke('hub:deleteClassSession', sessionId),
  openResource: (resource) => ipcRenderer.invoke('hub:openResource', resource),
  downloadResource: (resource) => ipcRenderer.invoke('hub:downloadResource', resource),
  getInboxDetail: (kind, id) => ipcRenderer.invoke('hub:getInboxDetail', kind, id),
  syncToUsbPhone: (cleanOnly?: boolean) => ipcRenderer.invoke('hub:syncToUsbPhone', cleanOnly),
  checkForUpdates: (silent?: boolean) => ipcRenderer.invoke('hub:checkForUpdates', silent),
  installUpdate: (info) => ipcRenderer.invoke('hub:installUpdate', info),
  onUpdateProgress: (cb) => {
    const handler = (_e: unknown, p: { percent: number; stage: string }) => cb(p)
    ipcRenderer.on('update-progress', handler)
    return () => ipcRenderer.removeListener('update-progress', handler)
  },
  onStateChanged: (cb) => {
    const handler = (_e: unknown, state: AppState) => cb(state)
    ipcRenderer.on('state-changed', handler)
    return () => ipcRenderer.removeListener('state-changed', handler)
  }
}

contextBridge.exposeInMainWorld('hub', api)
contextBridge.exposeInMainWorld('hubPlatform', process.platform)
contextBridge.exposeInMainWorld('hubNav', {
  onNavigate: (cb: (route: string) => void) => {
    const handler = (_e: unknown, route: string) => cb(route)
    ipcRenderer.on('navigate', handler)
    return () => ipcRenderer.removeListener('navigate', handler)
  }
})
