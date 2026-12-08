"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vite_1 = require("vite");
const path_1 = __importDefault(require("path"));
exports.default = (0, vite_1.defineConfig)({
    root: 'public',
    base: './',
    build: {
        outDir: path_1.default.resolve(__dirname, 'dist/renderer'),
        emptyOutDir: true,
        rollupOptions: {
            input: {
                main: path_1.default.resolve(__dirname, 'public/index.html'),
                chat: path_1.default.resolve(__dirname, 'public/chat.html'),
            },
        },
    },
});
//# sourceMappingURL=vite.config.js.map