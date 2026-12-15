/** @type {import('jest').Config} */
const os = require('os');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.ts'],
  setupFilesAfterEnv: ['<rootDir>/src/test-setup/mkdtemp-cleanup.ts'],
  // 小内存机器收 worker 防 earlyoom 击杀（实测：4G 开发机 + earlyoom -m 10，
  // 3 worker 峰值压穿 10% 红线、2 worker 亦偶发、1 worker 最低点仍余 500MB+；
  // 跑完全绿也可能在退出前一刻被 SIGTERM 成 exit 143）。大内存机器按核数一半，
  // 全量套件照跑、断言不减。
  maxWorkers: os.totalmem() < 8 * 1024 * 1024 * 1024 ? 1 : '50%',
  // 单 worker 长跑会累积 RSS（ts-jest 进程内缓存），到套件尾段照样压红线；
  // 超限回收 worker 把峰值钉在 limit 附近（编译产物走 jest 磁盘缓存，重启成本低）。
  workerIdleMemoryLimit: '500MB',
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/__tests__/**',
    '!specs/**',
  ],
  coverageThreshold: {
    global: {
      branches: 50,
      functions: 50,
      lines: 50,
      statements: 50,
    },
  },
};