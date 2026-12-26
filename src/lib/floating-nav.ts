// Which screens carry the bottom tab bar, and which tab is lit on each. Pure so
// the rule is testable without rendering: the bar belongs to the top-level
// destinations only. A job page, the quote editor, voice intake, setup, sign-in
// and every customer page (/q, /c, /i) get no bar, because there the screen has
// its own single action and a bar would sit on top of it.

export type NavTabId = "motko" | "jobs" | "money";

export type NavTab = { id: NavTabId; href: string; label: string };

export const NAV_TABS: NavTab[] = [
  { id: "motko", href: "/dashboard", label: "motko" },
  { id: "jobs", href: "/jobs", label: "Jobs" },
  { id: "money", href: "/money", label: "Money" },
];

// Settings is the monogram at the top right of every tab, not a tab. The bar
// stays on it so the way back is one tap, with no tab lit.
const SECONDARY_SCREENS = ["/settings"];

const normalise = (pathname: string): string => {
  const path = pathname.split("?")[0] ?? "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
};

export const activeTab = (pathname: string): NavTabId | null => {
  const path = normalise(pathname);
  if (path === "/dashboard") return "motko";
  if (path === "/jobs" || path === "/jobs/archived") return "jobs";
  if (path === "/money") return "money";
  return null;
};

export const showsNavBar = (pathname: string): boolean => {
  const path = normalise(pathname);
  return activeTab(path) !== null || SECONDARY_SCREENS.includes(path);
};

// The round hi-vis mic opens the assistant already listening. It sits in the bar
// on Jobs and Money; on the motko tab the composer has its own mic.
export const showsMicButton = (pathname: string): boolean => {
  const tab = activeTab(pathname);
  return tab === "jobs" || tab === "money";
};

// Where the bar's mic goes: the assistant, listening.
export const LISTEN_HREF = "/dashboard?listen=1";
