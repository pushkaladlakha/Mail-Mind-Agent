/**
 * Theme: one localStorage key, one class on <html>. `.dark` on <html> also reaches
 * portaled dropdowns, dialogs and popovers, since they mount under <body>.
 */
export const THEME_KEY = "mm_theme";

export function readStoredDark(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) !== "light";
  } catch {
    return true;
  }
}

/** True when this device has an explicit choice saved. */
export function hasStoredTheme(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) !== null;
  } catch {
    return false;
  }
}

export function applyDark(dark: boolean) {
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  try {
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
  } catch {
    // Storage can be unavailable (private mode); the class still applies for this visit.
  }
}

/** Inlined in <head> so the saved theme applies before first paint (no light flash). */
export const themeBootScript = `(function(){var dark=true;try{dark=localStorage.getItem("${THEME_KEY}")!=="light"}catch(e){}var root=document.documentElement;root.classList.toggle("dark",dark);root.style.colorScheme=dark?"dark":"light"})()`;
