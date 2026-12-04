import { formatBytes, MAX_FILE_BYTES } from '../../lib/boardFile';

// Opens the file picker for a board file and reads the chosen file. Resolves
// to { name, text }, to { name, error } when it can't be read, or to null when
// nothing was chosen. Call it straight from a click or key handler: browsers
// only open the picker in response to the user.
export function pickBoardFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.hidden = true;
    const finish = (value) => {
      input.remove();
      resolve(value);
    };
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
      } else if (file.size > MAX_FILE_BYTES) {
        finish({ name: file.name, error: `"${file.name}" is ${formatBytes(file.size)}, far bigger than a board can be, so it wasn't read.` });
      } else {
        try {
          finish({ name: file.name, text: await file.text() });
        } catch {
          finish({ name: file.name, error: `"${file.name}" couldn't be read.` });
        }
      }
    });
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}
