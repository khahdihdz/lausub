export function downloadBlob(
  data: Blob | string | Uint8Array,
  filename: string,
  mime = 'application/octet-stream',
): void {
  const part: BlobPart =
    data instanceof Uint8Array ? (data.slice().buffer as ArrayBuffer) : data;
  const blob = data instanceof Blob ? data : new Blob([part], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a moment to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function baseName(filename: string): string {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}
