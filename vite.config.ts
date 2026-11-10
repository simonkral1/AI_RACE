import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const agentTarget = env.VITE_AGENT_SERVER_URL?.trim() || 'http://127.0.0.1:8788';

  // Every AI call goes to the agent server (server/agentServer.ts). Its per-tier timeouts are at most
  // 120s (strategic), so the proxy allows a margin above that.
  const agentProxy = {
    target: agentTarget,
    changeOrigin: true,
    timeout: 130000,
    proxyTimeout: 130000,
  };

  return {
    server: {
      proxy: {
        '/api/agents': agentProxy,
        '/api/gm': agentProxy,
      },
    },
  };
});
