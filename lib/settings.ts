/**
 * Налаштування, які міняють люди.
 *
 * Деякі числа в системі належать не програмі, а роботі: скільки хвилин до
 * початку періоду ще можна прийняти замовлення — це про те, як сьогодні
 * їздять, і міняти його має бути можна без випуску нової версії.
 */
import { createServiceClient } from '@/lib/supabase/service'

type Service = ReturnType<typeof createServiceClient>

export const DEFAULTS = {
  /** Скільки хвилин до початку періоду він ще приймає замовлення */
  delivery_buffer_minutes: 20,
  /** Самостійне опрацювання замовлень із сайту */
  auto_process_site_orders: true,
  /**
   * Самостійне опрацювання маркетплейсних замовлень.
   *
   * Вимкнене за замовчуванням: прийняти замовлення на майданчику — це
   * обіцянка покупцеві, і вмикати її має людина.
   */
  marketplace_autoprocess: false,
  /** З якого складу відвантажують маркетплейсні замовлення */
  marketplace_warehouse: 'Гуртівня онлайн' as string,
  /**
   * Чий чат дізнається про маркетплейсне замовлення.
   *
   * Накладну під нього набиває Гуртівня — і саме там мають побачити
   * посилання на бланк. Склад відвантаження при цьому може бути інший,
   * тож це окреме налаштування, а не те саме число двічі.
   */
  marketplace_chat_warehouse: 'Гуртівня онлайн' as string,
  /** Дошка доставки в Trello — коротке посилання */
  trello_board: 'dIKowaNK' as string,
  /** Список, у який чинна інтеграція кладе свіжі картки */
  trello_new_list: '64071869483b7c6f5991699c' as string,
  /** Куди відкладати маркетплейсні замовлення — їх везе пошта, не кур'єр */
  trello_marketplace_list: '6ad85d88e8cb921c90f8e3cc' as string,
  /** Чи дописувати в картки номер ящика й бланк */
  trello_enrich: true,
  /** Сайт магазину — бот кличе туди по нове замовлення */
  site_url: 'https://halytska-svizhyna.ua' as string,
  /** Телефон відділу доставки — його бот дає клієнтові */
  delivery_phone: '0 800 300 262' as string,
  /**
   * Чи переносити статус замовлення на сайт, у кабінет покупця.
   *
   * «off» — не переносити, «test» — лише для телефонів зі списку нижче,
   * «all» — для всіх. Починаємо з «test»: поки сайт сам пише покупцеві
   * листи на частину станів, бачити це має той, хто налаштовує, а не
   * клієнти.
   */
  site_status_push: 'off' as 'off' | 'test' | 'all',
  /** Чиї замовлення беруть участь у перевірці переносу статусів */
  site_status_push_phones: [] as string[],
  /** Мітка, з якою бот приводить людей на сайт — щоб бачити, скільки їх */
  site_utm: 'utm_source=telegram&utm_medium=bot&utm_campaign=hs_delivery_bot' as string,
} as const

export type SettingKey = keyof typeof DEFAULTS

export async function getSetting<K extends SettingKey>(
  service: Service,
  key: K,
): Promise<typeof DEFAULTS[K]> {
  const { data } = await service.from('app_settings').select('value').eq('key', key).maybeSingle()
  if (data?.value === undefined || data?.value === null) return DEFAULTS[key]
  return data.value as typeof DEFAULTS[K]
}

export async function getSettings(
  service: Service,
): Promise<typeof DEFAULTS> {
  const { data } = await service.from('app_settings').select('key, value')
  const out = { ...DEFAULTS } as Record<string, unknown>
  for (const row of data ?? []) {
    if (row.key in DEFAULTS && row.value != null) out[row.key as string] = row.value
  }
  return out as typeof DEFAULTS
}

export async function setSetting(
  service: Service,
  key: SettingKey,
  value: unknown,
  by?: string,
): Promise<void> {
  await service.from('app_settings').upsert({
    key, value, updated_at: new Date().toISOString(), updated_by: by ?? null,
  }, { onConflict: 'key' })
}
