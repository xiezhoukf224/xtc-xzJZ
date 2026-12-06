'use strict';
const os = require('node:os');
const originalHome = os.homedir;
os.homedir = function testHome() { return process.env.HOME || originalHome(); };
