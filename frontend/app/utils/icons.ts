// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { h, type Component } from 'vue'
import {
  Check,
  CircleCheck,
  CircleClose,
  Close,
  Clock,
  CopyDocument,
  Delete,
  Document,
  Download,
  Edit,
  EditPen,
  FolderAdd,
  InfoFilled,
  Key,
  Link,
  Message,
  Moon,
  Plus,
  Refresh,
  Search,
  Sunny,
  SwitchButton,
  Upload,
  View,
  WarnTriangleFilled,
} from '@element-plus/icons-vue'
import type { MdiIconName } from './mdiIcons'

// For the few icons @element-plus/icons-vue doesn't have, render the
// UnoCSS/Iconify `mdi` icon (see uno.config.ts)
// as a tiny functional component so it can be used anywhere a Component is
// expected, same as the Element Plus icon imports above (e.g. Button's
// `icon` prop). New names must be added to MDI_ICONS (mdiIcons.ts) so UnoCSS
// generates their CSS.
function mdiIcon(name: MdiIconName): Component {
  // Sized like the Element Plus SVG icons (1em square); inline style also
  // beats Element's `.el-dropdown-menu__item i { margin-right }`, which
  // otherwise squeezes the icon inside its fixed-width <el-icon>
  return () => h('i', { class: `i-mdi-${name}`, style: { width: '1em', height: '1em', margin: 0 } })
}

/**
 * The app's icon set, for use with Element Plus's `icon` prop
 * (e.g. `<el-button :icon="IconTrash" />`).
 */
export const IconBan = CircleClose
export const IconCheck = Check
export const IconCheckCircle = CircleCheck
export const IconCopy = CopyDocument
export const IconDownload = Download
export const IconExclamationTriangle = WarnTriangleFilled
export const IconEye = View
export const IconFile = Document
export const IconFileImport = FolderAdd
export const IconFilePdf = mdiIcon('file-pdf-box')
export const IconHistory = Clock
export const IconInfoCircle = InfoFilled
export const IconKey = Key
export const IconLightbulb = mdiIcon('lightbulb-on-outline')
export const IconLink = Link
export const IconMenu = mdiIcon('menu')
export const IconMoon = Moon
export const IconPenToSquare = EditPen
export const IconPencil = Edit
export const IconPlus = Plus
export const IconMail = Message
export const IconRefresh = Refresh
export const IconSearch = Search
export const IconSignOut = SwitchButton
export const IconSunny = Sunny
export const IconTimes = Close
export const IconTrash = Delete
export const IconUpload = Upload
export const IconUserPlus = mdiIcon('account-plus')
