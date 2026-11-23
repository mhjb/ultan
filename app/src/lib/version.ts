/** Application version. Keep in lockstep with package.json "version". */
export const APP_VERSION = "0.3.30";

/** Display form for the page footer (lowercase v, as in the house style). */
export function appVersionLabel(version: string = APP_VERSION): string {
  return `v${version}`;
}
