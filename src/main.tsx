import { render } from "preact";
import { App } from "./app/App";
import { watchUpdates } from "./app/update";
import { notebookLoaded } from "./store/store";
import { finishFormer } from "./sync/former";
import { sync } from "./sync/switch";

const root = document.getElementById("app");
if (root) render(<App />, root);

// Once the notebook is there: both read it.
void notebookLoaded.then(() => {
  if (sync.isSetUp()) void sync.load().catch(() => {});
  void finishFormer();
});
watchUpdates();
