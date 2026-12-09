import { db, ROOM_CATEGORIES, type CategoryEntry, type MaterialTag, type Project, type Room, type RoomCategory } from '../../db'

export interface ExportMaterial {
  /** Materialtaggens kod, t.ex. "Klinker 1" eller (för Utrustning) utrustningens namn. */
  kod: string
  /** Taggens fulla beskrivning (skild från koden – t.ex. hela materialspecifikationen). */
  beskrivning: string
  /** Radens egen fritextnotering, t.ex. en åtgärd ("Lagas och målas") eller var/hur den gäller. */
  notering: string
  /** Bara relevant för Utrustning – tomt för golv/vägg/tak. */
  antal: number
}

export interface ExportCategory {
  materials: ExportMaterial[]
  ovrigt: string
}

export interface ExportRoom {
  id: string
  roomNumber: string
  roomName: string
  levelName: string
  antalPersoner: string
  funktionsbeskrivning: string
  dagsljus: string
  storlek: string
  categories: Record<RoomCategory, ExportCategory>
}

export interface ProjectExportData {
  /** Sorterat per nivå (högst plan först) och rumsnummer – samma ordning i alla exportformat. */
  rooms: ExportRoom[]
  tags: MaterialTag[]
}

/**
 * Samlar in och normaliserar all rumsdata för export (Excel, Word, …) på ett ställe – framför allt
 * så att "ett rum kopplat till ett typrum exporterar typrummets data" (se effectiveDataForRoom)
 * och sorteringsordningen garanterat stämmer överens mellan alla exportformat istället för att
 * råka divergera när ett av dem ändras för sig.
 */
export async function gatherProjectExportData(project: Project): Promise<ProjectExportData> {
  const [rooms, levels, tags, roomTypes] = await Promise.all([
    db.rooms.where('projectId').equals(project.id).toArray(),
    db.levels.where('projectId').equals(project.id).toArray(),
    db.materialTags.where('projectId').equals(project.id).toArray(),
    db.roomTypes.where('projectId').equals(project.id).toArray(),
  ])
  const levelById = new Map(levels.map((l) => [l.id, l]))
  const tagById = new Map(tags.map((t) => [t.id, t]))
  const roomTypeById = new Map(roomTypes.map((t) => [t.id, t]))

  const records = await db.inventoryRecords
    .where('roomId')
    .anyOf(rooms.map((r) => r.id))
    .toArray()
  const recordByRoomId = new Map(records.map((r) => [r.roomId, r]))

  type EffectiveData = Pick<
    import('../../db').InventoryRecord,
    'categories' | 'antalPersoner' | 'funktionsbeskrivning' | 'dagsljus' | 'storlek'
  >
  const effectiveDataForRoom = (room: Room): EffectiveData | undefined => {
    if (room.roomTypeId) return roomTypeById.get(room.roomTypeId)
    return recordByRoomId.get(room.id)
  }

  const sortedRooms = [...rooms].sort((a, b) => {
    const orderA = a.levelId ? (levelById.get(a.levelId)?.order ?? Infinity) : Infinity
    const orderB = b.levelId ? (levelById.get(b.levelId)?.order ?? Infinity) : Infinity
    if (orderA !== orderB) return orderB - orderA
    if (a.levelId !== b.levelId) return (a.levelId ?? '').localeCompare(b.levelId ?? '')
    return a.roomNumber.localeCompare(b.roomNumber, 'sv', { numeric: true })
  })

  const emptyCategory = (): ExportCategory => ({ materials: [], ovrigt: '' })

  const toExportCategory = (entry: CategoryEntry): ExportCategory => ({
    materials: entry.materials.map((m) => {
      const tag = tagById.get(m.tagId)
      return {
        kod: tag?.code?.trim() || 'Okänd tagg',
        beskrivning: tag?.description ?? '',
        notering: m.note,
        antal: m.antal ?? 1,
      }
    }),
    ovrigt: entry.ovrigt,
  })

  const exportRooms: ExportRoom[] = sortedRooms.map((room) => {
    const levelName = room.levelId ? (levelById.get(room.levelId)?.name ?? '') : ''
    const record = effectiveDataForRoom(room)
    const categories = Object.fromEntries(
      ROOM_CATEGORIES.map((c) => [c, record ? toExportCategory(record.categories[c]) : emptyCategory()]),
    ) as Record<RoomCategory, ExportCategory>

    return {
      id: room.id,
      roomNumber: room.roomNumber,
      roomName: room.roomName,
      levelName,
      antalPersoner: record?.antalPersoner ?? '',
      funktionsbeskrivning: record?.funktionsbeskrivning ?? '',
      dagsljus: record?.dagsljus ?? '',
      storlek: record?.storlek ?? '',
      categories,
    }
  })

  return { rooms: exportRooms, tags }
}
