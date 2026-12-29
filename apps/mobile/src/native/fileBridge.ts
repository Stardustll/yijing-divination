import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { triggerBrowserDownload } from '@yijing/app-features';

/** Minimal `@capacitor/filesystem` surface for native archive file read/write. */
export interface FilesystemPluginLike {
  writeFile(options: {
    path: string;
    data: string;
    directory?: Directory;
    encoding?: Encoding;
    recursive?: boolean;
  }): Promise<{ uri: string }>;
  readFile(options: {
    path: string;
    directory?: Directory;
    encoding?: Encoding;
  }): Promise<{ data: string | Blob }>;
}

/** Minimal `@capacitor/share` surface for native Android SAF / iOS Share Sheet export. */
export interface SharePluginLike {
  share(options: {
    title?: string;
    text?: string;
    url?: string;
    dialogTitle?: string;
  }): Promise<{ activityType?: string }>;
}

/** Options for native/web archive file export. */
export interface MobileFileBridgeOptions {
  native?: boolean;
  filesystem?: FilesystemPluginLike;
  share?: SharePluginLike;
}

/** Result returned after exporting a `.yijing` archive file. */
export interface ExportMobileArchiveFileResult {
  mode: 'native-share' | 'browser-download';
  filename: string;
  uri?: string;
}

/** Result returned after importing a `.yijing` or legacy `.json` archive file. */
export interface ImportedMobileArchiveFile {
  filename: string;
  content: string;
}

/**
 * Export a generic UTF-8 text file (e.g. `.yijing` archive or `.html` classical report) using
 * `@capacitor/filesystem` + `@capacitor/share` when native, or a browser download outside native shells.
 *
 * @param filename Target file name (e.g. `report.html` or `yijing-backup.yijing`).
 * @param content Serialized UTF-8 text content.
 * @param mimeType Browser Blob MIME type for non-native fallback.
 * @param options Optional platform and Capacitor plugin overrides.
 * @returns Exported native URI (or filename in web fallback) and whether native share was invoked.
 */
export async function exportMobileTextFile(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8',
  options: MobileFileBridgeOptions = {}
): Promise<{ path: string; shared: boolean }> {
  const isNative = options.native ?? Capacitor.isNativePlatform();
  if (isNative) {
    const fs = options.filesystem ?? Filesystem;
    const share = options.share ?? Share;
    const written = await fs.writeFile({
      path: filename,
      data: content,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true
    });
    await share.share({
      title: filename,
      text: mimeType.includes('html') ? '易道卷宗古典排盘报告 (.html)' : '易道卷宗便携备份档案 (.yijing)',
      url: written.uri,
      dialogTitle: mimeType.includes('html') ? '导出排盘 HTML 报告' : '导出易道卷宗档案'
    });
    return { path: written.uri, shared: true };
  }

  triggerBrowserDownload(filename, content, mimeType);
  return { path: filename, shared: false };
}

/**
 * Export a `.yijing` portable archive string using `@capacitor/filesystem` + `@capacitor/share`
 * (Android SAF / iOS Share Sheet) when native, falling back to browser Blob download outside native shells.
 *
 * @param filename Target file name (e.g. `yijing-backup-2026-12-26.yijing`).
 * @param content Serialized UTF-8 JSON archive content.
 * @param options Optional platform and Capacitor plugin overrides.
 * @returns Delivery mode and native file URI when written natively.
 */
export async function exportMobileArchiveFile(
  filename: string,
  content: string,
  options: MobileFileBridgeOptions = {}
): Promise<ExportMobileArchiveFileResult> {
  const exported = await exportMobileTextFile(
    filename,
    content,
    'application/json;charset=utf-8',
    options
  );
  if (exported.shared) {
    return {
      mode: 'native-share',
      filename,
      uri: exported.path
    };
  }
  return {
    mode: 'browser-download',
    filename
  };
}

function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('读取文件内容失败'));
    reader.readAsText(blob, 'utf-8');
  });
}

/**
 * Import a `.yijing` or legacy `.json` archive file from:
 * - an explicit `File` object,
 * - a native Capacitor file URI via `@capacitor/filesystem`, or
 * - an interactive `<input type="file">` picker fallback.
 *
 * @param source Optional explicit `File` or native file path/URI.
 * @param options Optional Capacitor plugin overrides.
 * @returns Filename and UTF-8 text content.
 */
export async function importMobileArchiveFile(
  source?: File | { path: string; directory?: Directory },
  options: MobileFileBridgeOptions = {}
): Promise<ImportedMobileArchiveFile> {
  if (source instanceof File) {
    return {
      filename: source.name,
      content: await readBlobText(source)
    };
  }

  if (source && 'path' in source) {
    const fs = options.filesystem ?? Filesystem;
    const result = await fs.readFile({
      path: source.path,
      directory: source.directory,
      encoding: Encoding.UTF8
    });
    const content =
      typeof result.data === 'string' ? result.data : await readBlobText(result.data);
    const filename = source.path.split(/[\\/]/).pop() || 'backup.yijing';
    return { filename, content };
  }

  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持交互式文件选择，请传入 File 或文件路径');
  }

  return new Promise<ImportedMobileArchiveFile>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.yijing,.json,application/json';
    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      input.removeEventListener('cancel', onCancel);
      window.removeEventListener('focus', onWindowFocus);
      if (focusTimer !== null) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
    };
    const rejectCancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('已取消选择备份文件'));
    };
    const onCancel = () => rejectCancel();
    const onWindowFocus = () => {
      focusTimer = setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          rejectCancel();
        }
      }, 300);
    };
    input.addEventListener('cancel', onCancel, { once: true });
    window.addEventListener('focus', onWindowFocus, { once: true });
    input.onchange = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const file = input.files?.[0];
      if (!file) {
        reject(new Error('未选择任何备份文件'));
        return;
      }
      void readBlobText(file)
        .then((content) => resolve({ filename: file.name, content }))
        .catch(reject);
    };
    input.click();
  });
}
