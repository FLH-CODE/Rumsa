import * as XLSX from 'xlsx'
import JSZip from 'jszip'
import { db, ROOM_CATEGORIES, type MaterialTag, type Project, type RoomPhoto, type TagPhoto } from '../../db'
import { CATEGORY_LABEL } from '../inventory/categories'
import { gatherProjectExportData, type ExportCategory, type ExportRoom, type ExportSortOrder } from './gatherProjectExportData'

const HEADER = [
  'Nivå',
  'Rum',
  'Rumsnamn',
  'Antal personer',
  'Funktionsbeskrivning',
  'Dagsljus',
  'Storlek',
  'Kategori',
  'Material',
  'Övrigt',
  'Bilder',
]
const LEGEND_HEADER = ['Kategori', 'Kod', 'Beskrivning']

/** Ett filsystemsäkert namn för rummets bildmapp i zip-exporten, t.ex. "1015 SLUSS". */
function roomFolderName(room: ExportRoom): string {
  const label = `${room.roomNumber}${room.roomName ? ` ${room.roomName}` : ''}`.replace(/[\\/:*?"<>|]/g, '').trim()
  return label || room.id
}

/** Motsvarande för en taggs egen bildmapp, t.ex. "Klinker 2". */
function tagFolderName(tag: MaterialTag): string {
  const label = tag.code.replace(/[\\/:*?"<>|]/g, '').trim()
  return label || tag.id
}

function photoExtension(blob: Blob): string {
  if (blob.type === 'image/png') return 'png'
  if (blob.type === 'image/webp') return 'webp'
  return 'jpg'
}

/**
 * Exporterar all inventeringsdata i projektet till en Excel-fil – en rad per kategori med
 * innehåll per rum i huvudfliken (Kategori-kolumn, eftersom Golv/Vägg/Tak/Övrigt/Utrustning är
 * en fast indelning snarare än separata flikar), sorterat enligt `sortOrder` (standard: nivå,
 * högst plan först, sedan rumsnummer), plus en taggförteckning. Laddas ner direkt i webbläsaren.
 */
export async function exportProjectToExcel(project: Project, sortOrder: ExportSortOrder = 'level-room'): Promise<void> {
  const { rooms: sortedRooms, tags } = await gatherProjectExportData(project, sortOrder)

  const roomIds = sortedRooms.map((r) => r.id)
  const photos = await db.roomPhotos.where('roomId').anyOf(roomIds).toArray()
  const photosByRoomId = new Map<string, RoomPhoto[]>()
  for (const photo of photos) {
    const list = photosByRoomId.get(photo.roomId)
    if (list) list.push(photo)
    else photosByRoomId.set(photo.roomId, [photo])
  }

  const tagPhotos = await db.tagPhotos.where('tagId').anyOf(tags.map((t) => t.id)).toArray()
  const tagPhotosByTagId = new Map<string, TagPhoto[]>()
  for (const photo of tagPhotos) {
    const list = tagPhotosByTagId.get(photo.tagId)
    if (list) list.push(photo)
    else tagPhotosByTagId.set(photo.tagId, [photo])
  }

  const formatMaterials = (entry: Pick<ExportCategory, 'materials'>) =>
    entry.materials.map((m) => (m.notering ? `${m.kod} (${m.notering})` : m.kod)).join('; ')

  const data: (string | number)[][] = [HEADER]

  for (const room of sortedRooms) {
    const roomPhotoCount = photosByRoomId.get(room.id)?.length ?? 0
    // Hänvisar till zip-exportens mapp (se roomFolderName) istället för att försöka bädda in
    // bilderna i själva kalkylarket – xlsx-biblioteket som används saknar stöd för det.
    const photoLabel = roomPhotoCount > 0 ? `${roomPhotoCount} st (Bilder/Rum/${roomFolderName(room)})` : ''

    const categoriesWithContent = ROOM_CATEGORIES.filter(
      (c) => room.categories[c].materials.length > 0 || room.categories[c].ovrigt.trim(),
    )

    if (categoriesWithContent.length === 0) {
      data.push([
        room.levelName,
        room.roomNumber,
        room.roomName,
        room.antalPersoner,
        room.funktionsbeskrivning,
        room.dagsljus,
        room.storlek,
        '',
        '',
        '',
        photoLabel,
      ])
    } else {
      for (const category of categoriesWithContent) {
        const entry = room.categories[category]
        data.push([
          room.levelName,
          room.roomNumber,
          room.roomName,
          room.antalPersoner,
          room.funktionsbeskrivning,
          room.dagsljus,
          room.storlek,
          CATEGORY_LABEL[category],
          formatMaterials(entry),
          entry.ovrigt,
          photoLabel,
        ])
      }
    }
  }

  const workbook = XLSX.utils.book_new()

  const sheet = XLSX.utils.aoa_to_sheet(data)
  sheet['!cols'] = [
    { wch: 10 },
    { wch: 10 },
    { wch: 20 },
    { wch: 12 },
    { wch: 30 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 40 },
    { wch: 40 },
    { wch: 30 },
  ]
  XLSX.utils.book_append_sheet(workbook, sheet, 'Inventering')

  const legendData: (string | number)[][] = [LEGEND_HEADER]
  for (const category of ROOM_CATEGORIES) {
    const categoryTags = tags.filter((t) => t.category === category).sort((a, b) => a.code.localeCompare(b.code, 'sv'))
    for (const tag of categoryTags) {
      legendData.push([CATEGORY_LABEL[category], tag.code, tag.description])
    }
  }
  if (legendData.length > 1) {
    const legendSheet = XLSX.utils.aoa_to_sheet(legendData)
    legendSheet['!cols'] = [{ wch: 12 }, { wch: 16 }, { wch: 50 }]
    XLSX.utils.book_append_sheet(workbook, legendSheet, 'Taggar')
  }

  const dateStamp = new Date().toISOString().slice(0, 10)
  const safeName = project.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'Rumsa'
  const xlsxFileName = `${safeName} – inventering ${dateStamp}.xlsx`

  if (photos.length === 0 && tagPhotos.length === 0) {
    XLSX.writeFile(workbook, xlsxFileName)
    return
  }

  // Finns det bilder exporteras allt tillsammans som en zip (kalkylarket + en bildmapp per rum och
  // per tagg) – xlsx-biblioteket kan inte bädda in bilderna i själva arket, så en separat
  // nedladdning per bild (eller att bara tappa bort dem helt) hade varit mycket sämre.
  const zip = new JSZip()
  const xlsxContent = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  zip.file(xlsxFileName, xlsxContent)
  for (const room of sortedRooms) {
    const roomPhotos = photosByRoomId.get(room.id)
    if (!roomPhotos || roomPhotos.length === 0) continue
    const folder = `Bilder/Rum/${roomFolderName(room)}`
    roomPhotos.forEach((photo, index) => {
      zip.file(`${folder}/bild-${index + 1}.${photoExtension(photo.blob)}`, photo.blob)
    })
  }
  for (const tag of tags) {
    const tagPhotoList = tagPhotosByTagId.get(tag.id)
    if (!tagPhotoList || tagPhotoList.length === 0) continue
    const folder = `Bilder/Taggar/${tagFolderName(tag)}`
    tagPhotoList.forEach((photo, index) => {
      zip.file(`${folder}/bild-${index + 1}.${photoExtension(photo.blob)}`, photo.blob)
    })
  }
  const zipBlob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(zipBlob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName} – inventering ${dateStamp}.zip`
  link.click()
  URL.revokeObjectURL(url)
}
