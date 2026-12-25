// Which screens carry the floating bottom bar, and which tab is lit on each.
// Pure so the rule is testable without rendering: the bar belongs to the
// top-level destinations only. A job page, the quote editor, voice intake,
// sign-in and every customer page (/q, /c, /i) get no bar, because there the
// screen has its own single action and a bar would sit on top of it.

export type NavTabId = "home" | "jobs" | "money" | "settings";

export type NavTab = { id: NavTabId; href: string; label: string };

export const NAV_TABS: NavTab[] = [
  { id: "home", href: "/dashboard", label: "Home" },
  { id: "jobs", href: "/jobs", label: "Jobs" },
  { id: "money", href: "/money", label: "Money" },
  { id: "settings", href: "/settings", label: "Settings" },
];

// Screens that show the bar without belonging to one of the four tabs: they are
// reached from Home or Settings, and the bar stays so the way back is one tap.
const SECONDARY_SCREENS = ["/chat", "/motko"];

const normalise = (pathname: string): string => {
  const path = pathname.split("?")[0] ?? "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
};

export const activeTab = (pathname: string): NavTabId | null => {
  const path = normalise(pathname);
  if (path === "/dashboard") return "home";
  if (path === "/jobs" || path === "/jobs/archived") return "jobs";
  if (path === "/money") return "money";
  if (path === "/settings") return "settings";
  return null;
};

export const showsNavBar = (pathname: string): boolean => {
  const path = normalise(pathname);
  return activeTab(path) !== null || SECONDARY_SCREENS.includes(path);
};

// The mic is the product's main action; it floats on the two screens where a
// new quote is the natural next step. Not on /motko, which is the voice hub.
export const showsMicButton = (pathname: string): boolean => {
  const tab = activeTab(pathname);
  return tab === "home" || tab === "jobs";
};
