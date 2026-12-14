// Sänkt från 1920: JPEG-encoding (canvas.toBlob, se nedan) visade sig vara den stora tidstjuven,
// inte avkodningen – och encode-tiden växer med antal pixlar. 1440px räcker fortfarande gott för
// att granska ett rum/en materialyta på en telefon-/plattskärm, men är ~56% så många pixlar som
// 1920 (och därmed grovt sett motsvarande snabbare att komprimera).
const MAX_DIMENSION = 1440
const TARGET_BYTES = 1_000_000
const MIN_QUALITY = 0.4
// Filer under den här gränsen tas den vanliga, säkra vägen i decodeScaled nedan – de är garanterat
// redan små nog i bildmått också (en flera MB stor kamerabild kan inte bli så liten utan att redan
// vara nedskalad), så resize-under-avkodning-tricket (som tvingar fram EN EXAKT bredd och därmed
// skulle kunna FÖRSTORA en redan liten bild) är varken nödvändigt eller säkert att använda här.
const LARGE_FILE_BYTES = 2_000_000

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/**
 * Avkodar filen, nedskalad direkt om den är stor. En rak kamerabild kan vara 12–50+ megapixel på
 * en modern telefon/platta – att avkoda HELA den upplösningen (som den gamla, enkla vägen gjorde)
 * var den stora tidstjuven på svagare enheter, uppmätt till flera sekunder för en enda bild.
 * resizeWidth ber webbläsaren skala ner redan under avkodningen (t.ex. DCT-skalning för JPEG)
 * istället för att avkoda i full upplösning och skala ner efteråt. Bevarar bildförhållandet (bara
 * bredden styrs) – en stående bild (högre än bred) kan därför fortfarande bli högre än
 * MAX_DIMENSION, vilket fångas upp av ett andra, billigt pass (bitmapen är redan liten då, så det
 * passet kostar nästan ingenting oavsett hur stor originalbilden var).
 */
async function decodeScaled(file: File): Promise<ImageBitmap | null> {
  if (file.size > LARGE_FILE_BYTES) {
    try {
      let bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
        resizeWidth: MAX_DIMENSION,
        resizeQuality: 'medium',
      })
      if (bitmap.height > MAX_DIMENSION) {
        const wide = bitmap
        bitmap = await createImageBitmap(wide, { resizeHeight: MAX_DIMENSION, resizeQuality: 'medium' })
        wide.close()
      }
      return bitmap
    } catch {
      // Faller igenom till den vanliga avkodningen nedan om webbläsaren av någon anledning inte
      // klarar resize-alternativen för just den här filen.
    }
  }
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    // Vissa filformat (eller trasiga filer) går inte att avkoda via createImageBitmap.
    return null
  }
}

/**
 * Skalar ner och komprimerar ett bildfoto (från kameran eller bildrullen) innan det sparas –
 * en rak kamerabild kan annars vara 5–15 MB, vilket snabbt blir ett gäng hundra MB lagrat per
 * rum/tagg med flera bilder, och bidrar till den sortens minnestryck som (se tidigare
 * ändringar) kunde göra att kameran eller hela fliken slutade fungera. 1920px på längsta sidan
 * räcker gott för att granska ett rum/en materialyta i appen. Provar en gradvis lägre JPEG-
 * kvalitet tills resultatet är under ~1 MB (eller kvalitetsgolvet nås) – de allra flesta foton
 * landar redan på första eller andra försöket.
 */
export async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file

  const bitmap = await decodeScaled(file)
  if (!bitmap) return file

  // Skalar ytterligare ner om avkodningen ovan inte redan gjorde det (små filer tar den vanliga
  // vägen i decodeScaled och kan fortfarande vara större än MAX_DIMENSION) – no-op (scale 1) om
  // bitmapen redan är tillräckligt liten, så detta är säkert att köra oavsett väg ovan.
  const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    return file
  }
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()

  let blob: Blob | null = null
  for (const quality of [0.82, 0.7, 0.55, MIN_QUALITY]) {
    blob = await canvasToBlob(canvas, quality)
    if (blob && blob.size <= TARGET_BYTES) break
  }
  // Om inte ens lägsta kvaliteten kom under målet (t.ex. en väldigt detaljerad bild) – använd
  // ändå det sista (minsta) försöket istället för att falla tillbaka på originalet, som garanterat
  // är större.
  if (!blob) return file

  const newName = file.name.replace(/\.[^.]+$/, '') + '.jpg'
  return new File([blob], newName, { type: 'image/jpeg', lastModified: file.lastModified })
}
