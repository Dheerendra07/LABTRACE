// Runs before first paint so the page never flashes the wrong theme.
(() => {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const read = () => { try { return localStorage.getItem("labtrace-theme") || "auto"; } catch { return "auto"; } };
  const apply = () => {
    const choice = read();
    const theme = choice === "auto" ? (dark.matches ? "dark" : "light") : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0e100f" : "#f3f4f1");
  };
  dark.addEventListener("change", apply);
  window.labtraceTheme = { get: read, set: (value) => { try { localStorage.setItem("labtrace-theme", value); } catch { /* private mode */ } apply(); } };
  apply();
})();
