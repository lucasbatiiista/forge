import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

/* Dev: keep one React root across hot updates so edits apply without a page reload (Bun HMR + React Fast Refresh). */
const el = document.getElementById("root")!;
const root = import.meta.hot ? (import.meta.hot.data.root ??= createRoot(el)) : createRoot(el);
root.render(<App />);
