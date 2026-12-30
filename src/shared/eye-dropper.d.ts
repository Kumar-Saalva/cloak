/** Chrome's screen colour picker, which TypeScript's DOM library does not describe yet. */
declare class EyeDropper {
  open(): Promise<{ sRGBHex: string }>;
}
