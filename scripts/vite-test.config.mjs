// Vite settings for the browser suite. Local scratch copies under .local must not reload the pages under test.
export default {
  server:{watch:{ignored:['**/.local/**']}},
  optimizeDeps:{entries:['index.html']},
};
