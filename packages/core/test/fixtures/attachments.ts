import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createAttachmentStore } from '../../src/attachments'

export const testAttachments = () => createAttachmentStore(mkdtempSync(join(tmpdir(), 'ravu-attachments-')))
