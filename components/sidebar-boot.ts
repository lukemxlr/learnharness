export const SIDEBAR_STORAGE_KEY = "lh:sidebar-open";
export const SIDEBAR_AUTOCLOSE = 928;
export const DRAWER_BREAKPOINT = 1024;

const config = { key: SIDEBAR_STORAGE_KEY, autoClose: SIDEBAR_AUTOCLOSE, drawer: DRAWER_BREAKPOINT };

// Keep this function self-contained. The head script and React run the same
// calculation, including the narrower desktop breakpoint in Electron.
function sidebarLayout(win: Window, options: typeof config, boot: boolean) {
	const root = win.document.documentElement;
	const electron = win.navigator.userAgent.includes("Electron") && typeof win.lh?.expandWindow === "function";
	const width = Math.min(win.innerWidth, root.clientWidth || win.innerWidth);
	const narrow = electron && win.innerWidth < options.autoClose;
	const drawer = !electron && width < options.drawer;
	let stored = null;
	try { stored = win.localStorage.getItem(options.key); } catch { /* Use the default. */ }
	const requested = stored === null || stored === "1";
	if (boot && requested && !drawer && !narrow) root.dataset.lhSidebarOpen = "1";
	return { electron, narrow, drawer, requested };
}

export const readSidebarLayout = (win: Window) => sidebarLayout(win, config, false);
export const sidebarBootScript = `(${sidebarLayout.toString()})(window,${JSON.stringify(config)},true);`;
