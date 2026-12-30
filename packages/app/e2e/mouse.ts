/* The mouse of the screen itself. WebDriver's own starts a drag and drop but cannot carry it: the system follows the
   real pointer. */
import { dlopen, FFIType, type Pointer } from "bun:ffi";

const { ptr, i32, u32, u64 } = FFIType;
const load = () => ({
  x: dlopen("libX11.so.6", {
    XOpenDisplay: { args: [ptr], returns: ptr },
    XSync: { args: [ptr, i32], returns: i32 },
  }).symbols,
  test: dlopen("libXtst.so.6", {
    XTestFakeMotionEvent: { args: [ptr, i32, i32, i32, u64], returns: i32 },
    XTestFakeButtonEvent: { args: [ptr, u32, i32, u64], returns: i32 },
  }).symbols,
});
let lib: ReturnType<typeof load> | undefined;
let screen: Pointer | null = null;
let at = { x: 0, y: 0 };

function open() {
  lib ??= load();
  screen ??= lib.x.XOpenDisplay(null) as Pointer | null;
  if (!screen) throw new Error("there is no screen: run these tests with `bun run test:e2e`");
  return { ...lib, screen };
}
async function put(x: number, y: number) {
  const o = open();
  o.test.XTestFakeMotionEvent(o.screen, -1, Math.round(x), Math.round(y), 0);
  o.x.XSync(o.screen, 0);
  at = { x, y };
  await Bun.sleep(20);
}
async function button(down: boolean) {
  const o = open();
  o.test.XTestFakeButtonEvent(o.screen, 1, down ? 1 : 0, 0);
  o.x.XSync(o.screen, 0);
  await Bun.sleep(120);
}

export const mouse = {
  /** In steps, as a hand does: the page hears each. */
  async move(x: number, y: number, steps = 15) {
    const from = at;
    for (let i = 1; i <= steps; i++)
      await put(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
  },
  down: () => button(true),
  up: () => button(false),
};
