"use client";
/* Every content swap in Forge (views, a project's sections, tabs, board/list) has an exit and an entry, never a cut:
   the old content fades out and lifts a little (fast, ease-in), then the new one fades in and settles (ease-out).
   Only opacity and transform animate, so the GPU composites it and nothing reflows. */
import { AnimatePresence, motion, type Transition } from "motion/react";
import type { ReactNode } from "react";

export const swapOut: Transition = { duration: 0.12, ease: [0.4, 0, 1, 1] };
export const swapIn: Transition = { duration: 0.22, ease: [0, 0, 0.2, 1] };

export const swapMotion = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: swapIn },
  exit: { opacity: 0, y: -4, transition: swapOut },
};

/* sidebar texts: out fast when the rail closes, in a beat later when it opens (once there is room) */
export const railFade = (hiding: boolean): Transition => (hiding ? { duration: 0.1 } : { duration: 0.2, delay: 0.08 });

export function Swap({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={id} className={className} {...swapMotion}>
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
