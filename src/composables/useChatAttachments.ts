/**
 * New World - 多模态输入处理 composable
 *
 * 自 Chat.vue 机械抽出(代码结构整理):拖拽/粘贴文件处理、格式与大小校验、
 * 图片 base64 读取、附件列表增删、全局截图接入(消费 screenshotStore 的
 * 截图进入附件区,截图唯一旧截图替换,含 pending watcher)。screenshotStore 经
 * useScreenshotStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * 行为与文案口径不变;模板绑定名保持原样。
 */
import { nextTick, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useScreenshotStore } from '@/stores/screenshot';

interface AttachedFile {
  id: string;
  name: string;
  size: number;
  type: 'image' | 'document';
  mimeType: string;
  url?: string;
  base64?: string;
  path?: string;
  content?: string;
  source?: 'file' | 'screenshot';
}

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const ALLOWED_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h',
  '.html', '.css', '.scss', '.vue', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg',
  '.log', '.csv', '.sql',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico',
  '.pdf',
  '.xlsx', '.xls', '.docx', '.doc'
]);

export function useChatAttachments() {
  const screenshotStore = useScreenshotStore();
  const attachedFiles = ref<AttachedFile[]>([]);
  function handleDragOver(e: DragEvent): void {
    e.dataTransfer!.dropEffect = 'copy';
  }

  async function handleDrop(e: DragEvent): Promise<void> {
    const files = Array.from(e.dataTransfer?.files || []);
    await processFiles(files);
  }

  async function handlePaste(e: ClipboardEvent): Promise<void> {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          await processFiles([file]);
        }
      }
    }
  }

  async function processFiles(files: File[]): Promise<void> {
    for (const file of files) {
      const ext = '.' + file.name.split('.').pop()?.toLowerCase() || '';
    
      // 校验格式
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        ElMessage.warning(`不支持的文件格式: ${ext}`);
        continue;
      }
    
      // 校验大小
      if (file.size > MAX_FILE_SIZE) {
        ElMessage.warning(`文件大小超过限制 (${MAX_FILE_SIZE / 1024 / 1024}MB)`);
        continue;
      }

      const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'].includes(ext);
    
      // 读取文件内容
      const fileData = await readFileAsData(file, isImage);
    
      attachedFiles.value.push({
        id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
        name: file.name,
        size: file.size,
        type: isImage ? 'image' : 'document',
        mimeType: file.type,
        ...fileData
      });
    }
  }

  function readFileAsData(file: File, isImage: boolean): Promise<{ url?: string; base64?: string }> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        if (isImage) {
          const base64 = result.split(',')[1];
          resolve({ base64, url: result });
        } else {
          resolve({});
        }
      };
      if (isImage) {
        reader.readAsDataURL(file);
      } else {
        resolve({});
      }
    });
  }

  function removeAttachedFile(index: number): void {
    attachedFiles.value.splice(index, 1);
  }

  function clearAllAttachedFiles(): void {
    attachedFiles.value = [];
  }

  function applyPendingScreenshot(): void {
    const capture = screenshotStore.consume();
    if (!capture?.success || !capture.dataUrl) return;

    const base64 = capture.dataUrl.split(',')[1] || '';
    const capturedAt = new Date(capture.ts || Date.now());
    const stamp = capturedAt.toLocaleTimeString('zh-CN', { hour12: false });
    attachedFiles.value = attachedFiles.value.filter((file) => file.source !== 'screenshot');
    attachedFiles.value.push({
      id: `screenshot_${capture.ts || Date.now()}`,
      name: `屏幕截图 ${stamp}.png`,
      size: capture.sizeBytes ?? Math.floor((base64.length * 3) / 4),
      type: 'image',
      mimeType: 'image/png',
      url: capture.dataUrl,
      base64,
      source: 'screenshot',
    });

    nextTick(() => {
      const el = document.querySelector('.input-area textarea') as HTMLTextAreaElement | null;
      el?.focus();
    });
  }

  watch(
    () => screenshotStore.pending,
    () => applyPendingScreenshot(),
    { flush: 'post' },
  );

  return {
    attachedFiles,
    handleDragOver,
    handleDrop,
    handlePaste,
    processFiles,
    removeAttachedFile,
    clearAllAttachedFiles,
    applyPendingScreenshot,
  };
}
