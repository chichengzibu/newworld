/**
 * New World - 任务预览确认对话框簇(自 Chat.vue 抽出)
 *
 * Phase 2 任务执行前的预览确认:主进程经 task.onPreview 推送预览数据时打开对话框,
 * 可编辑首步内容;用户确认/取消时通过 previewResolve 兑现主进程等待的 Promise
 * (确认携带编辑后内容,取消不带)。listenForPreviewEvents 由视图 onMounted 调用以保持
 * 原有注册时序;无 electronAPI.task.onPreview 时静默不注册。不依赖任何 store,
 * 仅消费 window.electronAPI。
 */
import { ref, computed } from 'vue';

export function useTaskPreview() {
  // Phase 2: 任务预览确认状态
  const showPreviewDialog = ref(false);
  const previewData = ref<any>(null);
  const editedContent = ref('');
  let previewResolve: ((result: { confirmed: boolean; editedContent?: string }) => void) | null = null;

  const hasEditableContent = computed(() => {
    if (!previewData.value?.steps) return false;
    return previewData.value.steps.some((step: any) => step.contentFull);
  });

  function handlePreviewCancel() {
    showPreviewDialog.value = false;
    if (previewResolve) {
      previewResolve({ confirmed: false });
      previewResolve = null;
    }
  }

  async function handlePreviewConfirm() {
    showPreviewDialog.value = false;
    if (previewResolve) {
      previewResolve({ confirmed: true, editedContent: hasEditableContent.value ? editedContent.value : undefined });
      previewResolve = null;
    }
  }

  // 监听预览事件
  function listenForPreviewEvents() {
    if (typeof window.electronAPI?.task?.onPreview !== 'function') return;

    const unsubscribe = window.electronAPI.task.onPreview((data: any) => {
      previewData.value = data;
      showPreviewDialog.value = true;

      if (hasEditableContent.value && data.steps.length > 0) {
        const firstStep = data.steps[0];
        editedContent.value = firstStep.contentFull || firstStep.contentPreview || '';
      }

      return new Promise((resolve) => {
        previewResolve = resolve;
      });
    });

    return unsubscribe;
  }

  return {
    showPreviewDialog,
    previewData,
    editedContent,
    hasEditableContent,
    handlePreviewCancel,
    handlePreviewConfirm,
    listenForPreviewEvents,
  };
}
