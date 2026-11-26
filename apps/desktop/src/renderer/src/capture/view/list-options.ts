/**
 * Options for `capture.list()` from the debug panel. Wi-Fi discovery starts Bonjour, which can
 * raise the macOS Local Network prompt, so it is opt-in (default off).
 */
export function listOptions(includeWifi: boolean): { includeWifi?: boolean } | undefined {
  return includeWifi ? { includeWifi: true } : undefined;
}

export const WIFI_HINT =
  'Wi-Fi discovery starts Bonjour (may show the macOS Local Network prompt). ' +
  "The phone's Wi-Fi switch must be on.";
