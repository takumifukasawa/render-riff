/**
 * Whether `device` is lost, asked after something on it failed. The failure can arrive just before
 * `device.lost` resolves, so this waits one task for it.
 */
export function deviceLost(device: GPUDevice): Promise<boolean> {
  if (!device.lost) return Promise.resolve(false); // the unit tests' fake devices
  return Promise.race([
    device.lost.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
  ]);
}
