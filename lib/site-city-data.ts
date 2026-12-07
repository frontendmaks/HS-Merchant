/**
 * Відповідь сайту про місто — одна на всіх, хто її питає.
 *
 * З цього запиту живуть дві речі: карта зон (який склад везе за адресою)
 * і години доставки складів (яке вікно бачив покупець). Доти кожна
 * тягнула його собі окремо, двома запитами поспіль.
 *
 * 7 грудня о 5:00 сайт відповів на обидва не даними, а сторінкою
 * перевірки браузера — тією, що мигає «Loading…» і через 55 секунд
 * перезавантажує себе. Для `fetch` це просто HTML замість JSON: обидва
 * проходи впали, карта зон і години лишились учорашніми, і дізнались
 * ми про це не зі «Стану», а з форми оператора, де зник вечірній період.
 *
 * Тому тепер: питаємо раз, а не двічі; не віримо першій невдачі —
 * заглушка живе секунди, і друга спроба за кілька секунд зазвичай
 * отримує дані; і хоч би чим усе скінчилось, кажемо це вголос — прохід
 * пише свою невдачу в журнал, а сторінка «Стан системи» показує її
 * червоним разом із текстом помилки.
 */

/**
 * Звідки сайт бере карту й години.
 *
 * Файл карти міняють, завантажуючи новий JSON у налаштуваннях магазину, і
 * адреса файлу щоразу інша. Тому питаємо сайт, що в нього зараз вибрано
 * для Львова, — тим самим запитом, яким його власна карта тягне зони.
 */
export const CITY_DATA_URL =
  'https://halytska-svizhyna.ua/wp-admin/admin-ajax.php?action=get_city_data&city=' +
  encodeURIComponent('Львів') + '&lang=uk'

export interface CityData {
  areas?: Record<string, { color?: string; coordinates?: { lat: number; lng: number }[] }>
  shops?: { title?: string; shop_delivery_hours?: { id?: string; from?: string; to?: string }[] | false }[]
}

/**
 * Скільки разів стукаємо і як довго чекаємо між спробами.
 *
 * Три спроби з паузами 4 і 9 секунд — це приблизно півхвилини на все,
 * з запасом до межі в хвилину, яку Vercel дає проходу. Більше й не
 * треба: сторінка перевірки або зникає за секунди, або тримається
 * годинами, і в другому випадку ще десять спроб нічого не дадуть —
 * там потрібна людина.
 */
const WAITS_MS = [4_000, 9_000]

/** Відповідь, яка починається з «<», — це сторінка, а не дані */
const looksLikePage = (body: string) => body.trimStart().startsWith('<')

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export interface CityDataResult {
  data: CityData | null
  /** Чому не вийшло — цей текст бачить людина на сторінці «Стан системи» */
  error?: string
  /** Скільки спроб знадобилось: 2 і 3 означають, що сайт відповів не одразу */
  tries: number
}

/**
 * Відповідь сайту або зрозуміла причина, чому її немає.
 *
 * Не кидає: і карта, і години однаково вміють лишитись при своїй копії,
 * а виняток посеред нічного проходу перетворив би дрібну невдачу
 * одного запиту на тишу всього розкладу.
 */
export async function fetchCityData(): Promise<CityDataResult> {
  let last = 'Сайт не відповів'

  for (let attempt = 0; attempt <= WAITS_MS.length; attempt++) {
    if (attempt) await sleep(WAITS_MS[attempt - 1])

    try {
      const res = await fetch(CITY_DATA_URL, {
        signal: AbortSignal.timeout(12_000),
        /*
         * Називаємось своїм ім'ям.
         *
         * Видавати себе за чужий браузер було б і неправдою, і поганою
         * опорою: захист на боці хостингу все одно дивиться не лише на
         * підпис. А от упізнаване ім'я дає те, чого інакше немає, —
         * можливість пропустити саме нас, не відчиняючи дверей усім.
         */
        headers: {
          'User-Agent': 'HS-Merchant/1.0 (панель замовлень Галицької Свіжини)',
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
        },
      })

      if (!res.ok) { last = `Сайт відповів ${res.status}`; continue }

      const body = await res.text()
      if (looksLikePage(body)) {
        last = 'Сайт віддав сторінку перевірки браузера замість даних'
        continue
      }

      try {
        return { data: JSON.parse(body) as CityData, tries: attempt + 1 }
      } catch {
        last = 'Відповідь сайту не читається як JSON'
      }
    } catch (e) {
      last = e instanceof Error ? e.message : String(e)
    }
  }

  const tries = WAITS_MS.length + 1
  return { data: null, tries, error: `${last} (спроб: ${tries})` }
}
