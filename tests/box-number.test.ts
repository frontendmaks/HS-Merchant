import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Номер ящика в одного замовлення — один.
 *
 * Поле номера спільне з 1С: коли замовлення стає на комплектацію, число
 * туди ставить і вона, і ми. Доки наше число жило лише в Мерчанті, 1С
 * бачила поле порожнім і вписувала власне — замовлення Меклич Уляни
 * 9 грудня взяло 64 (на бланку в чаті складу) і 65 (в угоді й у списку).
 */
const chat = readFileSync('lib/bitrix-chat.ts', 'utf8')
const sync = readFileSync('lib/bitrix-sync.ts', 'utf8')

describe('номер ящика', () => {
  it('узятий із журналу номер одразу стає в угоду', () => {
    const claimed = chat.slice(chat.indexOf('if (claimed?.length)'), chat.indexOf('} else {', chat.indexOf('if (claimed?.length)')))
    expect(claimed).toContain('updateDealChecked')
    expect(claimed).toContain('[BOX_NUMBER_FIELD]: String(reserved.number)')
  })

  it('порожнє поле угоди не стирає наш номер', () => {
    expect(sync).toContain('if (dealBox == null || existing.chat_sent_at) {')
    expect(sync).toContain("delete (patch as { manual_number?: number | null }).manual_number")
  })

  it('бланк уже надіслано — число з угоди не перебиває наше', () => {
    const rule = sync.slice(sync.indexOf('const dealBox ='), sync.indexOf('if (patch) {'))
    expect(rule).toContain('existing.chat_sent_at')
    expect(rule).toContain('boxToDeal = ourBox')
    // а коли бланка ще не було — наше число вертається в обіг
    expect(rule).toContain('releaseNumber')
  })

  it('прохід бачить, чи пішов бланк', () => {
    expect(sync).not.toContain("auto_problem, updated_at, sync_hash'")
    expect(sync).toContain("auto_problem, chat_sent_at, updated_at, sync_hash'")
  })

  it('відхилене число в журнал не пишемо', () => {
    expect(sync).toContain('if (boxToDeal == null && fields.manual_number != null')
  })
})
