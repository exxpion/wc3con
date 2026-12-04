import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('connector', {
  // ── Auth ──────────────────────────────────────────────────────────────────
  registerStart: (username: string, password: string, email: string) =>
    ipcRenderer.invoke('connector:register-start', username, password, email),

  registerConfirm: (username: string, code: string) =>
    ipcRenderer.invoke('connector:register-confirm', username, code),

  login: (username: string, password: string) =>
    ipcRenderer.invoke('connector:login', username, password),

  logout: () =>
    ipcRenderer.invoke('connector:logout'),

  forgotPassword: (email: string) =>
    ipcRenderer.invoke('connector:forgot-password', email),

  resetPassword: (email: string, code: string, newPassword: string) =>
    ipcRenderer.invoke('connector:reset-password', email, code, newPassword),

  // ── Rooms ─────────────────────────────────────────────────────────────────
  createRoom: (name: string, map: string) =>
    ipcRenderer.invoke('connector:create-room', name, map),
  uploadMap: (filePath: string) =>
    ipcRenderer.invoke('connector:upload-map', filePath),

  joinRoom: (roomId: string) =>
    ipcRenderer.invoke('connector:join-room', roomId),

  leaveRoom: () =>
    ipcRenderer.invoke('connector:leave-room'),

  // ── File / Launch ─────────────────────────────────────────────────────────
  selectWC3Path: () =>
    ipcRenderer.invoke('connector:select-wc3-path'),

  selectMapPath: () =>
    ipcRenderer.invoke('connector:select-map-path'),

  launchWC3: (path: string) =>
    ipcRenderer.invoke('connector:launch-wc3', path),

  openChat: () =>
    ipcRenderer.invoke('chat:open'),

  sendPing: () =>
    ipcRenderer.invoke('connector:send-ping'),

  // ── Events from main process ──────────────────────────────────────────────
  onStatus: (cb: (data: { connected: boolean }) => void) =>
    ipcRenderer.on('connector:status', (_e, data) => cb(data)),

  onRoomList: (cb: (rooms: any[]) => void) =>
    ipcRenderer.on('connector:room-list', (_e, rooms) => cb(rooms)),

  onRoomCreated: (cb: (roomId: string) => void) =>
    ipcRenderer.on('connector:room-created', (_e, roomId) => cb(roomId)),

  onRoomJoined: (cb: (roomId: string) => void) =>
    ipcRenderer.on('connector:room-joined', (_e, roomId) => cb(roomId)),

  onRoomRestored: (cb: (data: { roomId: string; role: string }) => void) =>
    ipcRenderer.on('connector:room-restored', (_e, data) => cb(data)),

  onNotice: (cb: (message: string) => void) =>
    ipcRenderer.on('connector:notice', (_e, message) => cb(message)),

  onBanner: (cb: (data: { title: string; hint: string }) => void) =>
    ipcRenderer.on('connector:banner', (_e, data) => cb(data)),

  onRoomLeft: (cb: () => void) =>
    ipcRenderer.on('connector:room-left', () => cb()),

  onPing: (cb: (rtt: number) => void) =>
    ipcRenderer.on('connector:ping', (_e, rtt) => cb(rtt)),

  onError: (cb: (error: string) => void) =>
    ipcRenderer.on('connector:error', (_e, error) => cb(error)),
});
