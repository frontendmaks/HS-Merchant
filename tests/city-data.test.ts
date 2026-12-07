import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchCityData } from '@/lib/site-city-data'

/*
 * 7 грудня о 5:00 сайт відповів на запит про місто не даними, а
 * сторінкою перевірки браузера. Обидва проходи — карта зон і години
 * складів — впали на `JSON.parse`, і цілий день панель жила вчорашньою
 * копією.
 */
const page = '\n<!DOCTYPE html>\n<html><head><title>Loading...</title></head></html>'
const data = { areas: { zone_1: {} }, shops: [{ title: 'Гуртівня онлайн' }] }

const reply = (body: string, ok = true) => ({
  ok, status: ok ? 200 : 503, text: async () => body,
})

/** Проганяє спроби, не чекаючи пауз між ними */
async function run() {
  vi.useFakeTimers()
  const promise = fetchCityData()
  await vi.runAllTimersAsync()
  const out = await promise
  vi.useRealTimers()
  return out
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('відповідь сайту про місто', () => {
  it('дані з першої спроби — більше нікуди не стукаємо', async () => {
    const fetchMock = vi.fn(async () => reply(JSON.stringify(data)))
    vi.stubGlobal('fetch', fetchMock)

    const out = await run()
    expect(out.data).toEqual(data)
    expect(out.error).toBeUndefined()
    expect(out.tries).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('сторінка перевірки — не вирок: друга спроба приносить дані', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply(page))
      .mockResolvedValueOnce(reply(JSON.stringify(data)))
    vi.stubGlobal('fetch', fetchMock)

    const out = await run()
    expect(out.data).toEqual(data)
    expect(out.tries).toBe(2)
  })

  it('коли не вийшло жодного разу — кажемо чому й скільки стукали', async () => {
    const fetchMock = vi.fn(async () => reply(page))
    vi.stubGlobal('fetch', fetchMock)

    const out = await run()
    expect(out.data).toBeNull()
    expect(out.tries).toBe(3)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(out.error).toContain('сторінку перевірки')
    expect(out.error).toContain('спроб: 3')
  })

  it('мережа мовчить — помилка теж зрозуміла, а не виняток', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout') }))

    const out = await run()
    expect(out.data).toBeNull()
    expect(out.error).toContain('timeout')
  })

  it('500 від сайту теж варте повтору', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply('', false))
      .mockResolvedValueOnce(reply(JSON.stringify(data)))
    vi.stubGlobal('fetch', fetchMock)

    expect((await run()).data).toEqual(data)
  })
})
