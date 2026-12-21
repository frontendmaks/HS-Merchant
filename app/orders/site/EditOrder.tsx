'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Overlay, { ProductPicker, field, money, type Line } from '@/components/OrderLinesPicker'
import { deliveryFeeFor, isDeliveryLine, isFastDeliveryLine } from '@/lib/delivery-fee'
import { SLOTS } from '@/lib/delivery-slots'
import { useViewingOrder, useOrderViewers, type Viewer } from '@/lib/use-order-presence'

/**
 * Правка замовлення з сайту.
 *
 * Той самий підбір товарів, що й при прийомі телефоном — бо це та сама
 * робота: оператор говорить із клієнтом і міняє замовлення. Після збереження
 * угода в Бітріксі оновлюється, інакше склад збирав би стару версію.
 */
export default function EditOrder({ id, warehouses, onClose, me }: {
  id: string
  warehouses: string[]
  onClose: () => void
  /** Хто править — щоб інші бачили, що картка зайнята */
  me?: Viewer | null
}) {
  const router = useRouter()
  useViewingOrder(id, me ?? null)
  const viewers = useOrderViewers(id, me ?? null)
  const [lines, setLines] = useState<Line[]>([])
  const [address, setAddress] = useState('')
  const [warehouse, setWarehouse] = useState('')
  const [date, setDate] = useState('')
  const [slot, setSlot] = useState('')
  /* Вікна доставки цього складу — їх віддає сервер разом із замовленням */
  /* Ключ складу — той самий, що в налаштуваннях: без зайвих пробілів і
     в нижньому регістрі. Тримаємо його тут, а не тягнемо з бібліотеки
     періодів: вона ходить у базу службовим ключем, і в браузері їй не місце */
  const periodKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

  const [slotOptions, setSlotOptions] = useState<string[]>(SLOTS.map(s => s.label))
  /** Вікна кожного складу: ключ — назва в нижньому регістрі, як у налаштуваннях */
  const [slotsByWarehouse, setSlotsByWarehouse] =
    useState<Record<string, string[]>>({})
  const [zone, setZone] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  /** Чи був рядок доставки в замовленні, коли ми його відкрили */
  const [hadDelivery, setHadDelivery] = useState(false)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      const r = await fetch(`/api/orders/${id}/site`)
      const d = await r.json()
      if (d.error) { setError(d.error); setLoading(false); return }

      setTitle(`${d.order.external_id ?? ''} · ${d.order.customer_name ?? ''}`)
      setAddress(d.order.address ?? '')
      setWarehouse(d.order.warehouse ?? '')
      setDate(d.order.delivery_date ?? '')
      setSlot(d.order.delivery_slot ?? '')
      if (Array.isArray(d.slots) && d.slots.length) setSlotOptions(d.slots as string[])
      if (d.slotsByWarehouse) {
        setSlotsByWarehouse(d.slotsByWarehouse as Record<string, string[]>)
      }
      setZone(d.order.delivery_zone ?? null)

      interface Item {
        id: string; title: string; unit: string | null; unit_weight: number | null
        price_per_unit: number; ordered_qty: number
        ordered_pieces: number | null; order_unit: 'кг' | 'шт' | null
        product_id: string | null; bitrix_product_id: number | null
      }
      setHadDelivery((d.items as Item[]).some(i => isDeliveryLine(i)))
      setLines((d.items as Item[]).map(i => ({
        key: i.id,
        product_id: i.product_id,
        bitrix_product_id: i.bitrix_product_id,
        title: i.title,
        unit: i.unit ?? 'шт',
        unit_weight: Number(i.unit_weight ?? 0),
        price_per_unit: Number(i.price_per_unit),
        qty: Number(i.ordered_qty),
        order_unit: i.order_unit,
        pieces: i.ordered_pieces,
      })))
      setLoading(false)
    })()
  }, [id])

  // Доставка перераховується на льоту: оператор міняє склад замовлення й має
  // бачити, що саме скаже клієнту
  const goods = lines.filter(l => !isDeliveryLine(l))
  /* Швидку доставку клієнт обрав і оплатив на сайті — її ціна не рахується за порогом */
  const fast = lines.find(isFastDeliveryLine)
  const goodsSum = goods.reduce((s, l) => s + l.qty * l.price_per_unit, 0)

  /*
   * Прибрану доставку не повертаємо.
   *
   * Поріг суми рахується сам, і це правильно, поки оператор рядка не
   * чіпав. Але він міг прибрати його свідомо — Новою поштою, самовивіз,
   * домовились окремо. Тоді рядок має лишитись прибраним: інакше він
   * зникає з екрана й повертається після збереження.
   */
  const dropped = hadDelivery && !lines.some(isDeliveryLine)
  const delivery = fast
    ? fast.qty * fast.price_per_unit
    : dropped || !goods.length ? 0 : deliveryFeeFor(goods)
  const total = goodsSum + delivery

  async function save() {
    setSaving(true)
    setError('')
    try {
      const r = await fetch(`/api/orders/${id}/site`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address, warehouse: warehouse || null,
          delivery_date: date || null, delivery_slot: slot || null,
          lines: (fast ? [...goods, fast] : goods).map(({ key, ...l }) => l),   // eslint-disable-line @typescript-eslint/no-unused-vars
          delivery_fee: !dropped,
        }),
      })
      /*
       * Порожня відповідь — теж відповідь.
       *
       * Коли виклик убили за часом або впала мережа, тіло приходить
       * порожнє, і `r.json()` кидає «Unexpected end of JSON input» —
       * текст, який оператору нічого не каже. Читаємо обережно й
       * пояснюємо словами.
       */
      const raw = await r.text()
      let d: {
        error?: string
        moved?: { date?: string; number?: number }
        /** День, якого доти не було: тепер замовлення в списку цього дня */
        dated?: { date?: string } | null
        number_note?: string
        crm_error?: string
      } = {}
      if (raw.trim()) {
        try { d = JSON.parse(raw) } catch { d = {} }
      }
      if (!raw.trim()) {
        throw new Error(r.ok
          ? 'Сервер не відповів до кінця. Оновіть сторінку: правки могли зберегтись'
          : `Сервер відповів помилкою ${r.status}. Оновіть сторінку й перевірте замовлення`)
      }
      if (!r.ok) throw new Error(d.error || 'Не вдалося зберегти')
      if (d.moved) {
        /*
         * Замовлення переїхало: на новий день це вже інше замовлення з
         * іншим номером. Кажемо який — його шукатимуть на складі саме за
         * ним, — і лише тоді закриваємо.
         */
        const note = d.number_note ? ` ${d.number_note}` : ''
        alert(`Перенесено на ${d.moved.date}. Новий номер — №${d.moved.number}.${note}`)
        router.refresh()
        onClose()
        return
      }
      if (d.number_note) {
        setError(`Збережено. ${d.number_note}`)
        setSaving(false)
        router.refresh()
        return
      }
      if (d.crm_error) {
        setError(`Збережено, але в Бітрікс не пішло: ${d.crm_error}`)
        setSaving(false)
        return
      }
      /*
       * День з'явився — ведемо оператора за замовленням.
       *
       * Без дня замовлення видно з будь-якої дати; з днем воно йде в
       * список свого дня. Якщо на екрані стоїть інший день, замовлення
       * з екрана зникає — і виглядає це так, ніби воно загубилось. Тому
       * кажемо, куди воно стало, і переводимо список туди ж.
       */
      if (d.dated?.date) {
        const q = new URLSearchParams(window.location.search)
        q.set('date', d.dated.date)
        q.delete('page')
        const [y, m, day] = d.dated.date.split('-')
        alert(`Замовлення стало на ${day}.${m}.${y} — показуємо цей день.`)
        onClose()
        router.push(`/orders/site?${q}`)
        router.refresh()
        return
      }
      router.refresh()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }

  return (
    <Overlay>
      <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-white font-semibold truncate">Правка замовлення</h2>
          <div className="text-zinc-500 text-xs truncate">{title}</div>
          {/* Поруч править ще хтось. Замків немає — збережеться те, що
              запишуть останнім, — тож домовитись треба зараз, не потім */}
          {viewers.length > 0 && (
            <div className="text-amber-500 text-xs mt-0.5 truncate">
              ● Це замовлення зараз править {viewers.join(', ')} — збережеться
              {' '}те, що запишуть останнім
            </div>
          )}
        </div>
        {/* Закриття — сорок чотири пікселі: у хрестик цілять пальцем */}
        <button onClick={onClose}
          className="text-zinc-500 hover:text-white text-xl w-11 h-11 lg:w-auto lg:h-auto
                     lg:px-1 shrink-0">×</button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-zinc-500 text-sm">Завантажуємо…</div>
      ) : (
        <div className="p-5 grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-5">
          <div className="space-y-4">
            <div>
              <label className="text-zinc-400 text-xs block mb-1">Адреса</label>
              <input value={address} onChange={e => setAddress(e.target.value)} className={field} />
              <div className="text-zinc-600 text-xs mt-1">
                {zone ? `зона ${zone}` : 'зону буде визначено після збереження'}
              </div>
            </div>

            <div>
              <label className="text-zinc-400 text-xs block mb-1">Склад замовлення</label>
              {/*
                * Склад міняє й періоди: вікна в них різні, і список має
                * іти за вибором. Інакше Гуртівні лишалось ЦУМівське
                * 17:00-20:00, якого вона не возить.
                */}
              <select
                value={warehouse}
                onChange={e => {
                  const next = e.target.value
                  setWarehouse(next)
                  const own = slotsByWarehouse[periodKey(next)]
                  if (own?.length) setSlotOptions(own)
                }}
                className={field}
              >
                <option value="">— не визначено —</option>
                {warehouses.map(w => <option key={w} value={w}>{w}</option>)}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-zinc-400 text-xs block mb-1">Дата доставки</label>
                <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} />
              </div>
              <div>
                <label className="text-zinc-400 text-xs block mb-1">Період</label>
                <select value={slot} onChange={e => setSlot(e.target.value)} className={field}>
                  <option value="">— не вказано —</option>
                  {/* Період угоди може бути не з наших трьох — «16:00-19:30»
                      домовили з клієнтом окремо. Показуємо його як є, інакше
                      поле виглядає порожнім, хоч період у замовленні стоїть */}
                  {slot && !slotOptions.includes(slot) && (
                    <option value={slot}>{slot} (домовлено окремо)</option>
                  )}
                  {slotOptions.map(l => <option key={l} value={l}>{l}</option>)}
                </select>
              </div>
            </div>
          </div>

          <ProductPicker lines={lines} onChange={setLines} total={total} />
        </div>
      )}

      {error && (
        <div className="mx-5 mb-3 bg-red-950/50 border border-red-800 rounded-lg px-3 py-2
                        text-red-400 text-xs">{error}</div>
      )}

      <div className="px-5 py-4 border-t border-zinc-800 flex items-center justify-between gap-3">
        <div className="text-zinc-400 text-sm">
          Сума: <span className="text-white font-semibold">{money(total)}</span>
          {delivery > 0 && (
            <span className="text-zinc-500">
              {' '}(товари {money(goodsSum)} + {fast
                ? <span className="text-amber-400 font-medium">швидка доставка {money(delivery)}</span>
                : <>доставка {money(delivery)}</>})
            </span>
          )}
          {goods.length > 0 && delivery === 0 && (
            <span className="text-emerald-500">
              {dropped ? ' · доставку прибрано' : ' · доставка безкоштовна'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={onClose}
            className="text-zinc-400 hover:text-white text-sm px-3 h-11 lg:h-auto lg:py-2">
            Скасувати
          </button>
          <button
            onClick={() => void save()}
            disabled={saving || loading || !goods.length}
            className="bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white
                       text-sm font-medium px-5 py-2 rounded-lg transition-colors"
          >
            {saving ? 'Зберігаємо…' : 'Зберегти'}
          </button>
        </div>
      </div>
    </Overlay>
  )
}
