/**
 * The app services the "chatrun" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service.
 *
 *   - loadConversation: the saved chat by its stable id, with the Brain it is filed in (the same
 *     function chat_read and GET /api/ai/chat/conversation read with).
 *   - registerLibraryFile: the Library, as every maker of a Library file calls it (chat_export
 *     files through lib/ai/agent/export.ts fileChatExport, which POST /api/ai/chat/export uses too).
 *
 * Store functions keep their own names: another family spreading the same function under the same
 * name changes nothing.
 *
 * Server-only.
 */

import { loadConversation } from "@/lib/ai/agent/conversation";
import { registerLibraryFile } from "@/lib/library/store";

export const CHATRUN_SERVICES = {
  loadConversation,
  registerLibraryFile,
};
