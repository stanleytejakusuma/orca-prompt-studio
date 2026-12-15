import { createPromptStudio } from './src/worker.mjs';

let studio;

export default function activate(orca) {
  studio?.deactivate();
  studio = createPromptStudio({ orca });
  return studio.activate();
}

export function deactivate() {
  studio?.deactivate();
  studio = undefined;
}
