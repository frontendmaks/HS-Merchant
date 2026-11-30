import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { getCurrentRole, canAccess } from '@/lib/getRole'
import { loadShopHours } from '@/lib/shop-hours'
import { loadPeriods, effectivePeriods, DEFAULT_ACCEPT_UNTIL } from '@/lib/delivery-periods'
import { WAREHOUSE_ID } from '@/lib/bitrix-deal'
import PeriodEditor from './PeriodEditor'

export const dynamic = 'force-dynamic'

/**
 * Періоди прийому й доставки по складах.
 *
 * Вікна доставки приходять із сайту — їх бачить покупець, і вони мають
 * збігатись. Час прийому наш: до нього замовлення на сьогодні ще має
 * сенс, після — найближчий можливий день уже завтра.
 *
 * Обидва можна виправити руками, і правка переживає нічне перечитування
 * сайту. Доти прийом був один на всю мережу, і Гуртівні, яка возить до
 * двадцятої, він обрізав вечір разом з усіма.
 */
export default async function PeriodsPage() {
  const role = await getCurrentRole()
  if (!canAccess('orders', role)) redirect('/')
  const canEdit = canAccess('deliveryPeriods', role)

  const service = createServiceClient()
  const [hours, periods] = await Promise.all([
    loadShopHours(service),
    loadPeriods(service),
  ])
  const rows = effectivePeriods(hours, periods)

  /* Склад у Бітріксі зветься з великої; у ключі він малими — вертаємо вигляд */
  const proper = new Map(
    Object.keys(WAREHOUSE_ID).map(n => [n.trim().replace(/\s+/g, ' ').toLowerCase(), n]),
  )

  return (
    <div className="bg-zinc-950 text-white space-y-4">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">Періоди прийому і доставки</h1>
        <p className="text-zinc-400 text-sm mt-0.5">
          Вікна доставки — як на сайті; час прийому — наш.
          Порожнє поле означає «як на сайті».
        </p>
      </div>

      <div className="flex gap-3 text-sm">
        <Link href="/orders/site" className="text-zinc-400 hover:text-white">
          ← Замовлення (Сайт)
        </Link>
      </div>

      {!canEdit && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2
                        text-zinc-400 text-xs">
          Дивитись може кожен, хто працює із замовленнями. Міняти — адміністратор,
          керівник або супер адміністратор.
        </div>
      )}

      {rows.length === 0 ? (
        <div className="bg-red-950/40 border border-red-900 rounded-lg px-3 py-2
                        text-red-400 text-sm">
          Годин із сайту ще немає. Їх забирає щоденний прохід карти зон —
          до того тут порожньо.
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rows.map(row => (
            <PeriodEditor
              key={row.warehouse}
              row={row}
              readOnly={!canEdit}
              title={proper.get(row.warehouse) ?? row.warehouse}
            />
          ))}
        </div>
      )}

      <p className="text-zinc-500 text-xs">
        Без власної правки прийом — {DEFAULT_ACCEPT_UNTIL}.
      </p>
    </div>
  )
}
