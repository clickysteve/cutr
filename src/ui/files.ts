/** Saving and opening files: the File System Access API where there is one, else download / input. */

interface SavePickerWindow {
  showSaveFilePicker?: (o: { suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
}

/** Ask where to save (when the browser can), then write. Returns false if the user cancelled. */
export async function saveFile(name: string, data: Blob, description = 'File'): Promise<boolean> {
  const w = window as unknown as SavePickerWindow;
  if (w.showSaveFilePicker) {
    let handle: FileSystemFileHandle;
    try {
      const ext = name.slice(name.indexOf('.'));
      handle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description, accept: { [data.type || 'application/octet-stream']: [ext] } }] });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return false;
      download(name, data);
      return true;
    }
    const s = await handle.createWritable();
    await s.write(data);
    await s.close();
    return true;
  }
  download(name, data);
  return true;
}

export function download(name: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Open a file chooser. Resolves with the chosen files (empty if cancelled). */
export function chooseFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((res) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);
    let done = false;
    const finish = (files: File[]) => {
      if (done) return;
      done = true;
      input.remove();
      res(files);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}
