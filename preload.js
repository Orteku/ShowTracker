'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('api', {
  load: call('store:load'),
  i18n: call('i18n:get'),
  save: call('store:save'),
  resolve: call('show:resolve'),
  fetchOne: call('show:fetch'),
  refresh: call('shows:refresh'),
  importTxt: call('import:txt'),
  exportBackup: call('backup:export'),
  importBackup: call('backup:import'),
  open: call('open'),
  authStatus: call('auth:status'),
  malConnect: call('mal:connect'),
  malDisconnect: call('mal:disconnect'),
  malUpdate: call('mal:update'),
  malList: call('mal:list'),
  traktStart: call('trakt:start'),
  traktPoll: call('trakt:poll'),
  traktCancel: call('trakt:cancel'),
  traktDisconnect: call('trakt:disconnect'),
  traktProgress: call('trakt:progress'),
  traktRate: call('trakt:rate'),
  traktDrop: call('trakt:drop'),
  traktWatched: call('trakt:watched'),
  malRedirect: call('mal:redirect'),
  ctxTarget: (inAddBox) => ipcRenderer.sendSync('ui:ctx-target', !!inAddBox),
  appVersion: call('app:version'),
  updateState: call('update:state'),
  updateCheck: call('update:check'),
  updateInstall: call('update:install'),
  onUpdate: (fn) => ipcRenderer.on('update:state', (_e, s) => fn(s)),
  onMaximized: (fn) => ipcRenderer.on('win:maximized', (_e, v) => fn(v)),
});
