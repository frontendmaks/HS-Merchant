/**
 * Порядковий номер із паперового журналу.
 *
 * Журнал ведеться в Google-таблиці, і він спільний: туди пишуть і з Мерчанта,
 * і руками. Тому номер беремо звідти, а не вигадуємо свій — інакше два
 * джерела нумерації розійдуться вже на першому дні.
 *
 * Якщо таблиця недоступна — замовлення все одно приймається з власним
 * номером. Втратити замовлення через чужий недоступний сервіс було б гірше,
 * ніж мати потім розбіжність у журналі, яку видно й можна виправити.
 */
import { createServiceClient } from '@/lib/supabase/service'
import { takeNumber, freeNumber, nextFreeNumber } from '@/lib/number-register'
import { readRange, writeCell, sheetsConfigured } from '@/lib/google-sheets'
import { nextManualNumber } from '@/lib/manual-orders'

type Service = ReturnType<typeof createServiceClient>

/** «2026-10-19» → «19.10», як названо вкладку. */
export const tabNameFor = (date: string) => {
  const [, m, d] = date.split('-')
  return `${d}.${m}`
}

const monthOf = (date: string) => `${date.slice(0, 7)}-01`

async function registerFor(service: Service, date: string): Promise<string | null> {
  const { data } = await service
    .from('manual_order_registers')
    .select('spreadsheet_id')
    .eq('month', monthOf(date))
    .maybeSingle()
  return (data?.spreadsheet_id as string) ?? null
}

/**
 * Той самий запис, але в нашому журналі.
 *
 * Пишемо в обидва місця: таблиця лишається головною для складу, а наш
 * журнал пам'ятає, хто взяв номер, коли й за яким замовленням — у
 * таблиці цього не спитати.
 */
async function noteTaken(
  service: Service,
  date: string,
  number: number,
  customerName: string,
  orderId: string | null = null,
): Promise<boolean> {
  return await takeNumber(service, { date, number, orderId, customerName })
}

/**
 * Дописує журналу, кому дістався номер.
 *
 * Номер резервують до того, як замовлення існує: спершу треба знати
 * число, щоб вписати його в угоду й на бланк. Через це в журналі
 * лишався рядок «зайнято, а ким — невідомо», і при розборі дня з нього
 * нічого не можна було дізнатись.
 */
export async function linkNumber(
  service: Service,
  { date, number, orderId }: { date: string; number: number; orderId: string },
): Promise<void> {
  await service.from('order_numbers')
    .update({ order_id: orderId })
    .eq('delivery_date', date).eq('number', number).is('released_at', null)
    .is('order_id', null)
}

export interface ReservedNumber {
  number: number
  source: 'register' | 'local'
  /** Що саме завадило взяти номер із журналу */
  note: string | null
}

/**
 * Номери, які цього дня вже за кимось, — хай навіть у таблиці їх стерли.
 *
 * Рахуємо всі: і видані нами, і проставлені в 1С. Раніше чужі номери
 * оминали, бо «там своя нумерація», — і журнал видавав число, яке 1С
 * уже зайняла. На складі від цього два ящики з однаковим номером, і
 * розрізнити їх нема як.
 *
 * Скасовані не рахуємо: їхній ящик нікуди не поїде, і тримати за ними
 * номер означає гнати нумерацію дня вперед на порожньому місці.
 */
async function takenNumbers(service: Service, date: string): Promise<Set<number>> {
  /*
   * Три джерела, і жодному з них не можна вірити окремо.
   *
   * Аркуш каже, що рядок порожній, — а його тримає живе замовлення, бо
   * ім'я звідти стерли руками. Журнал каже, що номер вільний, — а в
   * аркуші стоїть ім'я. Замовлення каже своє — а журнал про нього не
   * знає, бо номер приїхав із 1С.
   *
   * Тому зайнятим вважаємо номер, якщо так вважає бодай одне з трьох.
   * Зайвий пропущений номер коштує дірки в нумерації; виданий двічі —
   * двох ящиків з одним числом на складі.
   */
  const [{ data: orders }, { data: journal }] = await Promise.all([
    service.from('orders')
      .select('manual_number')
      .eq('delivery_date', date)
      .not('manual_number', 'is', null)
      .neq('status', 'Скасовано'),
    service.from('order_numbers')
      .select('number')
      .eq('delivery_date', date)
      .is('released_at', null),
  ])

  return new Set([
    ...(orders ?? []).map(o => Number(o.manual_number)),
    ...(journal ?? []).map(r => Number(r.number)),
  ])
}

/**
 * Найменший вільний номер у прочитаному аркуші.
 *
 * Рядок 1 — заголовки. Номер вважається вільним, коли навпроти нього немає
 * імені й коли його не тримає жодне наше замовлення на цю дату.
 *
 * Колір комірки до уваги не береться: червоним там позначають щось своє,
 * але ім'я в такому рядку стоїть, тобто номер зайнятий.
 */
function firstFree(
  rows: string[][],
  taken: Set<number>,
): { row: number; number: number } | null {
  let best: { row: number; number: number } | null = null

  for (let i = 1; i < rows.length; i++) {
    const n = Number((rows[i]?.[0] ?? '').toString().trim())
    const name = (rows[i]?.[1] ?? '').toString().trim()
    if (!Number.isFinite(n) || n <= 0 || name || taken.has(n)) continue
    if (!best || n < best.number) best = { row: i + 1, number: n }
  }

  return best
}

/**
 * Наступний номер за журналом — і запис імені навпроти нього.
 *
 * Береться **найменший вільний** номер, хоч би де він стояв. Раніше ми
 * шукали перший порожній рядок після останнього заповненого, і це давало
 * дірки: щойно замовлення переносили на інший день, його рядок звільнявся,
 * а нумерація йшла далі — на аркуші стояли 62, 63 порожні, а новому
 * замовленню видавався 68. Номер — це номер ящика, і діри в ньому
 * означають ящики, які ніхто не взяв.
 *
 * Рядок, номер якого вже тримає наше замовлення, оминаємо: порожня комірка
 * там означає не «вільно», а «ім'я стерли», і два замовлення під одним
 * номером на складі не розрізнити.
 *
 * Колір комірки до уваги не береться: червоним там позначають щось своє, але
 * ім'я в такому рядку стоїть, тобто номер зайнятий.
 *
 * Між читанням і записом хтось міг зайняти рядок руками, тому перед записом
 * комірка перечитується. Вікно лишається крихітним, і для журналу телефонних
 * замовлень цього досить.
 */
export async function reserveNumber(
  service: Service,
  date: string,
  customerName: string,
  orderId: string | null = null,
): Promise<ReservedNumber> {
  /*
   * Номер видає журнал Мерчанта. Таблиця — наслідок, а не умова.
   *
   * Доти головною була Google-таблиця: немає аркуша на місяць, не
   * відповів Google — немає й номера. 30 жовтня це спинило всі
   * листопадові замовлення: аркуш на листопад ніхто не завів, і
   * замовлення висіли без чисел, хоч журнал знав, що вільне.
   *
   * Тепер навпаки. Номер береться з журналу — він і так веде всі
   * правила: найменший вільний, зайняте чужим замовленням не чіпати,
   * скасоване за номер не змагається. Запис у таблицю лишається, бо
   * склад працює за аркушем, але невдача там не забирає номер: вона
   * лише стає приміткою, яку видно в замовленні.
   */
  for (let attempt = 0; attempt < 8; attempt++) {
    const number = await nextFreeNumber(service, date)
    if (number == null) {
      return {
        number: await nextManualNumber(service, date),
        source: 'local',
        note: `На ${date} у журналі не лишилось вільних номерів`,
      }
    }

    /*
     * Журнал вирішує суперечку.
     *
     * Відмовив — номер щойно взяв хтось інший, і треба брати наступний,
     * а не здаватись.
     */
    if (!await noteTaken(service, date, number, customerName, orderId)) continue

    return { number, source: 'register', note: await writeToSheet(service, date, number, customerName) }
  }

  return {
    number: await nextManualNumber(service, date),
    source: 'local',
    note: 'Номер зайняли під час запису — спробуйте ще раз',
  }
}

/**
 * Вписує ім'я в аркуш складу — найкраще, як вийде.
 *
 * Повертає примітку, якщо не вийшло: номер при цьому лишається за
 * замовленням, а рядок в аркуші доведеться звести руками. Мовчати про це
 * не можна — склад працює за аркушем.
 */
async function writeToSheet(
  service: Service,
  date: string,
  number: number,
  customerName: string,
): Promise<string | null> {
  if (!sheetsConfigured()) return 'Доступ до Google-таблиці не налаштовано'

  const spreadsheetId = await registerFor(service, date)
  if (!spreadsheetId) return `Таблицю на ${date.slice(0, 7)} не вказано`

  const tab = tabNameFor(date)
  const rows = await readRange(spreadsheetId, `'${tab}'!A1:B300`)
  if (!rows) return 'Таблиця не відповіла'

  /* Рядок шукаємо за самим числом: порядок рядків в аркуші наш не
     обов'язково повторює, а число в колонці «№» — повторює завжди */
  const row = rows.findIndex((r, i) => i > 0 && Number((r?.[0] ?? '').toString().trim()) === number)
  if (row < 0) return `У вкладці ${tab} немає рядка з номером ${number}`

  const taken = (rows[row]?.[1] ?? '').toString().trim()
  /* Те саме ім'я в рядку — не чужий номер, а наш же запис: так виглядає
     повторна спроба, і сперечатися з нею немає з ким */
  if (taken && taken !== customerName.trim()) {
    return `У таблиці номер ${number} уже за «${taken}» — звірте аркуш`
  }
  if (taken) return null

  return await writeCell(spreadsheetId, `'${tab}'!B${row + 1}`, customerName)
    ? null
    : 'Не вдалося записати в таблицю'
}

/** «2026-10-23» → «23.10»: так дату пишуть у самому аркуші */
const shortDate = (date: string) => {
  const [, m, d] = date.split('-')
  return `${d}.${m}`
}

/**
 * Номер, з якого замовлення поїхало, лишається зайнятим.
 *
 * Перенесення — не скасування. Ящика з цим номером того дня справді не
 * буде, але віддавати число наступному замовленню не можна: склад,
 * комірник і кур'єр уже говорять про «четвертий», у дзвінках і в чаті
 * він названий, і поява другого «четвертого» того самого дня плутає
 * саме там, де плутати найдорожче.
 *
 * Тому рядок не звільняємо, а переписуємо: замість імені — куди
 * замовлення поїхало. Для таблиці комірка лишається непорожньою, отже
 * зайнятою; для журналу рядок лишається взятим; а для людини видно, що
 * сталось, замість мовчазної дірки.
 */
export const MOVED_MARK = 'перенесено на '
export const CANCELED_MARK = 'скасовано'

/** Позначки, що тримають номер навмисно: прибирання їх не чіпає */
export const HELD_MARKS = [MOVED_MARK, CANCELED_MARK]

/** Чи тримає цей рядок номер навмисно, а не через покинутий резерв */
export const isHeldMark = (name: string | null | undefined): boolean =>
  HELD_MARKS.some(m => (name ?? '').startsWith(m))

/**
 * Закрити номер написом замість імені.
 *
 * Рядок не звільняємо, а переписуємо: для таблиці комірка лишається
 * непорожньою, отже зайнятою; для журналу рядок лишається взятим; а для
 * людини видно, що сталось, замість мовчазної дірки.
 *
 * Рядок лишається за тим самим замовленням. Без цього він виглядає як
 * покинутий резерв — зайнято, а ким, невідомо, — і прибирання, яке
 * шукає саме такі рядки, повертало його в обіг. Два номери так і
 * звільнились того ж дня, хоч мали лишатись закритими до вечора.
 */
async function blockNumber(
  service: Service,
  { number, date, mark, orderId = null }: {
    number: number; date: string; mark: string; orderId?: string | null
  },
): Promise<boolean> {
  await takeNumber(service, { date, number, orderId, customerName: mark })

  if (!sheetsConfigured()) return false

  const spreadsheetId = await registerFor(service, date)
  if (!spreadsheetId) return false

  const tab = tabNameFor(date)
  const rows = await readRange(spreadsheetId, `'${tab}'!A1:B300`)
  if (!rows) return false

  for (let i = 1; i < rows.length; i++) {
    if (Number((rows[i]?.[0] ?? '').toString().trim()) === number) {
      return await writeCell(spreadsheetId, `'${tab}'!B${i + 1}`, mark)
    }
  }
  return false
}

export async function blockMovedNumber(
  service: Service,
  { number, date, toDate, orderId = null }: {
    number: number; date: string; toDate: string; orderId?: string | null
  },
): Promise<boolean> {
  return blockNumber(service, {
    number, date, orderId, mark: `${MOVED_MARK}${shortDate(toDate)}`,
  })
}

/**
 * Номер скасованого замовлення теж лишається зайнятим.
 *
 * Доти ми його звільняли — міркування було просте: ящика не буде, хай
 * число працює далі. Але воно вже прозвучало: комірник записав «десятий»
 * на наліпці, кур'єр має його в маршруті, в чаті про нього домовлялись.
 * Другий «десятий» того самого дня плутає рівно там, де плутати
 * найдорожче — на складі з ящиками в руках.
 *
 * Тому замість звільнення пишемо в аркуш «скасовано»: число лишається
 * закритим до кінця дня, а в таблиці видно, чому воно порожнє.
 */
export async function blockCanceledNumber(
  service: Service,
  { number, date, orderId = null }: {
    number: number; date: string; orderId?: string | null
  },
): Promise<boolean> {
  return blockNumber(service, { number, date, orderId, mark: CANCELED_MARK })
}

/**
 * Вписує ім'я в аркуш складу під уже відомий номер.
 *
 * Номер ящика ставлять і в 1С — тоді він приїжджає до нас на замовленні
 * готовим, повз наш журнал і повз таблицю. У Мерчанті й на картці Trello
 * стоїть «№100», а комірник дивиться в аркуш і бачить навпроти сотого
 * порожній рядок: замовлення для нього не існує.
 *
 * Пишемо лише в порожню комірку. Зайнята означає, що номер за кимось
 * іншим, і це розбіжність, яку має розводити людина, а не ми мовчки.
 */
export async function noteNumberInSheet(
  service: Service,
  { date, number, customerName }: {
    date: string; number: number; customerName: string
  },
): Promise<'written' | 'taken' | 'skipped'> {
  if (!sheetsConfigured() || !customerName.trim()) return 'skipped'

  const spreadsheetId = await registerFor(service, date)
  if (!spreadsheetId) return 'skipped'

  const tab = tabNameFor(date)
  const rows = await readRange(spreadsheetId, `'${tab}'!A1:B300`)
  if (!rows) return 'skipped'

  for (let i = 1; i < rows.length; i++) {
    if (Number((rows[i]?.[0] ?? '').toString().trim()) !== number) continue

    const busy = (rows[i]?.[1] ?? '').toString().trim()
    if (busy) return busy === customerName.trim() ? 'written' : 'taken'

    return await writeCell(spreadsheetId, `'${tab}'!B${i + 1}`, customerName)
      ? 'written'
      : 'skipped'
  }

  return 'skipped'
}

/**
 * Переносить номер замовлення з одного дня на інший.
 *
 * Замовлення переносять цілком — разом із номером, під яким його знають на
 * складі й у розмові. Тож у журналі воно має зникнути з учорашнього аркуша
 * й з'явитись на завтрашньому під тим самим числом.
 *
 * Якщо на новий день це число вже зайняте, замовлення все одно переїжджає —
 * але під найменшим вільним номером того дня. Чуже замовлення в журналі ми
 * не переписуємо, а лишати замовлення взагалі без рядка на новому дні гірше,
 * ніж змінити йому число: ящика з таким номером просто не буде.
 *
 * Повертаємо той номер, під яким замовлення врешті стало, — викликач має
 * записати його в себе, інакше Мерчант і склад говоритимуть різними числами.
 */
export async function moveNumber(
  service: Service,
  { number, fromDate, toDate, customerName, orderId = null }: {
    number: number
    fromDate: string
    toDate: string
    customerName: string
    /** Замовлення, що переїжджає — за ним лишається закритий рядок */
    orderId?: string | null
  },
): Promise<{ ok: boolean; number: number; note: string | null }> {
  const same = { ok: false, number }
  if (!sheetsConfigured()) return { ...same, note: 'Журнал недоступний' }

  const [fromSheet, toSheet] = await Promise.all([
    registerFor(service, fromDate),
    registerFor(service, toDate),
  ])
  if (!fromSheet || !toSheet) return { ...same, note: 'Таблицю на ці дати не вказано' }

  const rowOf = (rows: string[][], n: number) => {
    for (let i = 1; i < rows.length; i++) {
      if (Number((rows[i]?.[0] ?? '').toString().trim()) === n) {
        return { row: i + 1, name: (rows[i]?.[1] ?? '').toString().trim() }
      }
    }
    return null
  }

  const toRows = await readRange(toSheet, `'${tabNameFor(toDate)}'!A1:B300`)
  if (!toRows) return { ...same, note: `Вкладка ${tabNameFor(toDate)} не відповіла` }

  const wanted = rowOf(toRows, number)
  let target = wanted && !wanted.name ? { row: wanted.row, number } : null
  let note: string | null = null

  if (!target) {
    // Номер зайнятий або такого рядка немає — шукаємо найменший вільний,
    // пропускаючи ті, що вже тримають наші ж замовлення того дня
    const free = firstFree(toRows, await takenNumbers(service, toDate))
    if (!free) {
      return { ...same, note: `У вкладці ${tabNameFor(toDate)} не лишилось вільних номерів` }
    }
    target = free
    note = wanted?.name
      ? `Номер ${number} на ${tabNameFor(toDate)} зайнятий — «${wanted.name}», дали ${free.number}`
      : `Номер ${number} на ${tabNameFor(toDate)} недоступний — дали ${free.number}`
  }

  const written = await writeCell(
    toSheet, `'${tabNameFor(toDate)}'!B${target.row}`, customerName,
  )
  if (!written) return { ...same, note: 'Не вдалося записати в журнал' }

  await noteTaken(service, toDate, target.number, customerName, orderId)

  /*
   * Старий рядок позначаємо після запису нового.
   *
   * Якщо щось піде не так, замовлення лишиться видимим бодай в одному
   * дні. І позначаємо, а не звільняємо: число, під яким замовлення вже
   * називали, того дня більше нікому не належить.
   */
  await blockMovedNumber(service, { number, date: fromDate, toDate, orderId })

  return { ok: true, number: target.number, note }
}

/** Чи готовий журнал до роботи — для підказки в інтерфейсі. */
export async function registerStatus(service: Service, date: string) {
  if (!sheetsConfigured()) {
    return { ready: false, note: 'Доступ до Google-таблиці не налаштовано' }
  }
  const spreadsheetId = await registerFor(service, date)
  if (!spreadsheetId) {
    return { ready: false, note: `Таблицю на ${date.slice(0, 7)} не вказано` }
  }
  const rows = await readRange(spreadsheetId, `'${tabNameFor(date)}'!A1:B1`)
  return rows
    ? { ready: true, note: null }
    : { ready: false, note: `Вкладки ${tabNameFor(date)} немає або немає доступу` }
}

/**
 * Звільняє рядок журналу — коли замовлення того дня більше не буде.
 *
 * Стирається лише ім'я, а не номер: номер належить аркушу, і рядок має
 * лишитись вільним для наступного замовлення, а не зникнути.
 */
/**
 * Номер, який замовлення вже мало, — назад.
 *
 * Перенесення й скасування знімають номер із замовлення: у ящику того
 * дня його не буде. Але в журналі число лишається за ним, із позначкою
 * «перенесено на 25.11» замість імені — щоб другий «шостий» того самого
 * дня не з'явився.
 *
 * А далі буває так, як із замовленням Драгомірова: перенесли на 25-те,
 * тоді передумали — скасували нову копію, а старе повернули в роботу на
 * 24-те. Номер при цьому не повертався нікуди: ні в замовлення, ні в
 * угоду. Комірник бачив «Спаковано» без числа й не знав, у який ящик
 * складати, а в журналі навпроти шостого стояло «перенесено».
 *
 * Тому повернення в роботу відновлює все троє: число в замовленні, ім'я
 * в журналі й номер ящика в угоді.
 */
export async function restoreNumber(
  service: Service,
  { orderId, date, customerName }:
    { orderId: string; date: string; customerName: string | null },
): Promise<number | null> {
  const { data } = await service.from('order_numbers')
    .select('number')
    .eq('order_id', orderId).eq('delivery_date', date).is('released_at', null)
    .order('number')
    .limit(1)

  const number = data?.[0]?.number as number | undefined
  if (number == null) return null

  await service.from('order_numbers')
    .update({ customer_name: customerName || 'замовлення' })
    .eq('order_id', orderId).eq('delivery_date', date).eq('number', number)

  return Number(number)
}

export async function releaseNumber(
  service: Service,
  { number, date, reason = 'рядок звільнено' }: {
    number: number; date: string; reason?: string
  },
): Promise<boolean> {
  /*
   * Свій журнал звільняємо завжди.
   *
   * Раніше це залежало від того, чи вдалося стерти ім'я в Google-таблиці:
   * таблиця мовчить — і номер лишається зайнятим у нас, хоч замовлення
   * вже немає. Дві причини в одному «не вийшло» розрізнити було нічим.
   *
   * Тепер наш запис не залежить від чужого сервісу, а невдача з таблицею
   * видно окремо — її повертаємо назовні.
   */
  await freeNumber(service, { number, date, reason })

  if (!sheetsConfigured()) return false

  const spreadsheetId = await registerFor(service, date)
  if (!spreadsheetId) return false

  const tab = tabNameFor(date)
  const rows = await readRange(spreadsheetId, `'${tab}'!A1:B300`)
  if (!rows) return false

  for (let i = 1; i < rows.length; i++) {
    if (Number((rows[i]?.[0] ?? '').toString().trim()) === number) {
      return await writeCell(spreadsheetId, `'${tab}'!B${i + 1}`, '')
    }
  }
  return false
}

/**
 * Прибирання покинутих резервів.
 *
 * Номер беруть до того, як замовлення існує: спершу треба знати число,
 * щоб вписати його в угоду й на бланк. Якщо створення не доходить до
 * кінця, рядок лишається зайнятим ніким — ні замовлення, ні ящика, а
 * число з обігу випало. У таблиці при цьому стоїть ім'я людини, якій
 * нічого не везуть.
 *
 * Кожна така невдача тепер прибирає за собою сама, але мережа рветься
 * й посеред прибирання. Тому раз на годину проходимо ще й слідом: якщо
 * рядок зайнятий без замовлення довше, ніж триває оформлення, і на це
 * число немає живого замовлення — повертаємо його в обіг.
 */
export async function sweepStaleHolds(
  service: Service,
  { minutes = 30 }: { minutes?: number } = {},
): Promise<{ looked: number; freed: number }> {
  const result = { looked: 0, freed: 0 }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })
  const edge = new Date(Date.now() - minutes * 60_000).toISOString()

  const { data } = await service
    .from('order_numbers')
    .select('delivery_date, number, customer_name, order_id')
    .is('released_at', null)
    .lt('taken_at', edge)
    .gte('delivery_date', today)
    /*
     * Перенесене не чіпаємо.
     *
     * «Перенесено на 23.10» — це не покинутий резерв, а навмисне
     * закритий номер: ящика з ним того дня не буде, але й віддавати
     * його нікому не можна, бо про це число вже говорили. Воно тримає
     * рядок свідомо, і прибирання тут не для нього.
     */
    .not('customer_name', 'ilike', `${MOVED_MARK}%`)
    .not('customer_name', 'ilike', `${CANCELED_MARK}%`)

  const holds = (data ?? []) as {
    delivery_date: string; number: number; customer_name: string | null; order_id: string | null
  }[]
  result.looked = holds.length

  for (const hold of holds) {
    // Закрите навмисно — перенесене чи скасоване — прибирання не стосується
    if (isHeldMark(hold.customer_name)) continue

    /*
     * Живе замовлення на це число — не чіпаємо.
     *
     * Питаємо не «чи є в рядка замовлення», а «чи тримає це число хоч
     * якесь живе замовлення». Різниця з'явилась на Іванишин: її рядок
     * вказував на замовлення, яке тим часом переїхало на сусідній
     * номер, — і число лишалось зайнятим за тим, хто його не має.
     */
    /*
     * Скасоване замовлення теж тримає своє число.
     *
     * Тут стояло `neq('status', 'Скасовано')` — і прибирання вважало
     * рядок покинутим, щойно єдине замовлення на ньому скасували. Через
     * півгодини число ставало вільним, і його діставав наступний: 9
     * листопада так повторився 41, 7 листопада — 54, і то двічі.
     *
     * Покинутий резерв — це рядок, за яким немає **жодного** замовлення:
     * обірвана спроба, недороблене телефонне. Скасоване замовлення — не
     * обірвана спроба, воно було.
     */
    const { count } = await service
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('delivery_date', hold.delivery_date)
      .eq('manual_number', hold.number)

    if (count) continue

    await releaseNumber(service, {
      number: hold.number,
      date: hold.delivery_date,
      reason: 'резерв без замовлення',
    })
    result.freed++
  }

  return result
}

/**
 * Хиба про аркуш минуща — на відміну від решти.
 *
 * Адреса в селі, якого геокодер не знає, такою й лишиться, і напис
 * поруч із замовленням правдивий назавжди. А «Таблицю на 2026-12 не
 * вказано» правдиве рівно до тієї миті, коли аркуш на грудень заведуть,
 * — і стає неправдою, якої ніхто не стирає. Оператор бачить її вранці
 * першого грудня на замовленнях, що впали ще в листопаді, і йде питати
 * про таблицю, яка давно на місці.
 */
const SHEET_MISSING = /Таблицю на \d{4}-\d{2} не вказано/g

/** Той самий перелік хиб, але вже без згадки про відсутній аркуш. */
export function withoutSheetNote(problem: string | null): string | null {
  const rest = (problem ?? '')
    .replace(SHEET_MISSING, '')
    .replace(/\s*,\s*,\s*/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .trim()
  return rest || null
}

/**
 * Дописує в аркуш тих, кого туди не взяли свого часу.
 *
 * Номер замовлення отримало, а рядок в аркуші лишився порожнім — склад
 * працює за аркушем і про таке замовлення з нього не дізнається. Доти
 * це лагодилось руками, бо огляд удруге до замовлення не повертається.
 *
 * Повертаємось самі: щойно аркуш з'явився, вписуємо ім'я й прибираємо
 * напис. Якщо аркуша все ще немає — нічого не міняємо, напис лишається
 * на місці й лишається правдою.
 */
export async function repairSheetRows(
  service: Service,
  { limit = 50 }: { limit?: number } = {},
): Promise<{ checked: number; fixed: number }> {
  const out = { checked: 0, fixed: 0 }
  if (!sheetsConfigured()) return out

  /* Те саме вікно, що й в огляду: позавчорашній ящик уже або поїхав,
     або ні, і вписувати його в аркуш запізно */
  const horizon = new Date(Date.now() - 36 * 3600_000).toISOString().slice(0, 10)

  const { data } = await service
    .from('orders')
    .select('id, delivery_date, manual_number, customer_name, auto_problem')
    .like('auto_problem', '%Таблицю на%')
    .gte('delivery_date', horizon)
    .limit(limit)

  for (const o of data ?? []) {
    out.checked++
    const date = o.delivery_date as string | null
    const number = o.manual_number as number | null
    if (!date || number == null) continue

    const note = await writeToSheet(
      service, date, number, (o.customer_name as string | null) ?? 'замовлення з сайту',
    )
    // Аркуша досі немає або рядок за кимось іншим — це вже не минуще
    if (note) continue

    await service.from('orders')
      .update({ auto_problem: withoutSheetNote(o.auto_problem as string | null) })
      .eq('id', o.id as string)
    out.fixed++
  }

  return out
}
