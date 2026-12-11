import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import type { Project } from '../../db'
import { gatherProjectExportData, type ExportMaterial, type ExportSortOrder } from './gatherProjectExportData'

/** Materialradens fält i mallen – `antal` lämnas tom (inte "1") när den inte är satt, så en mall
 * som skriver ut `{antal}` inte fyller varje golv-/väggrad med ett meningslöst ettatal. */
function toTemplateMaterial(m: ExportMaterial) {
  return {
    kod: m.kod,
    beskrivning: m.beskrivning,
    notering: m.notering,
    antal: m.antal > 1 ? String(m.antal) : '',
  }
}

/** docxtemplaters fel radar upp en `.properties.errors`-lista (en per trasig tagg) istället för
 * ett enda meddelande – utan att plocka ut dem ser användaren bara "Unknown error" i konsolen. */
function describeTemplateError(err: unknown): string {
  const errors = (err as { properties?: { errors?: unknown } })?.properties?.errors
  if (Array.isArray(errors) && errors.length > 0) {
    const messages = errors.map((e) => (e as { properties?: { explanation?: string } })?.properties?.explanation ?? String(e))
    return `Mallen innehåller fel:\n${messages.join('\n')}`
  }
  return err instanceof Error ? err.message : 'Okänt fel vid generering av Word-dokumentet.'
}

/**
 * Fyller en Word-mall (.docx) med projektets rumsdata via docxtemplater och laddar ner resultatet.
 * Mallen äger sidans utseende/varumärke helt själv – den här funktionen bidrar bara datan, som en
 * loop `{#rum}…{/rum}` (plus nästlade `{#golv}…{/golv}`/`{#vagg}…{/vagg}`/`{#tak}…{/tak}`/
 * `{#utrustning}…{/utrustning}`/`{#ovrigtMaterial}…{/ovrigtMaterial}`) förväntas konsumera. Se
 * README i features/export för taggnamnen.
 */
export async function exportProjectToWord(
  project: Project,
  templateFile: File,
  sortOrder: ExportSortOrder = 'level-room',
): Promise<void> {
  const { rooms } = await gatherProjectExportData(project, sortOrder)

  const templateBuffer = await templateFile.arrayBuffer()
  let zip: PizZip
  try {
    zip = new PizZip(templateBuffer)
  } catch {
    throw new Error('Filen kunde inte läsas som en Word-mall (.docx).')
  }

  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true })

  const templateRooms = rooms.map((room) => ({
    rumsnummer: room.roomNumber,
    rumsnamn: room.roomName,
    niva: room.levelName,
    antalPersoner: room.antalPersoner,
    funktionsbeskrivning: room.funktionsbeskrivning,
    dagsljus: room.dagsljus,
    storlek: room.storlek,
    golv: room.categories.golv.materials.map(toTemplateMaterial),
    golvOvrigt: room.categories.golv.ovrigt,
    vagg: room.categories.vagg.materials.map(toTemplateMaterial),
    vaggOvrigt: room.categories.vagg.ovrigt,
    tak: room.categories.tak.materials.map(toTemplateMaterial),
    takOvrigt: room.categories.tak.ovrigt,
    utrustning: room.categories.utrustning.materials.map(toTemplateMaterial),
    utrustningOvrigt: room.categories.utrustning.ovrigt,
    ovrigtMaterial: room.categories.ovrigt.materials.map(toTemplateMaterial),
    ovrigt: room.categories.ovrigt.ovrigt,
  }))

  try {
    doc.render({ projekt: project.name, rum: templateRooms })
  } catch (err) {
    throw new Error(describeTemplateError(err))
  }

  const blob = doc.getZip().generate({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    // Utan detta lagras zipens filer okomprimerade (generate()s default) – en mall med bilder i
    // sidhuvudet blir då flera gånger större nedladdad än vad den egentligen behöver vara.
    compression: 'DEFLATE',
  }) as Blob

  const dateStamp = new Date().toISOString().slice(0, 10)
  const safeName = project.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'Rumsa'
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName} – rumsbeskrivning ${dateStamp}.docx`
  link.click()
  URL.revokeObjectURL(url)
}
