import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadPlace, matchesPlace, savePlace } from './guest-writing-place'

const lines = ['前文。', '同一句。', '同一句。', '末尾。']
const text = lines.join('\n')
const source = { projectId: 'project', fileId: 'file', path: '自取名.tex', baseContent: text }
const offset = text.lastIndexOf('一句')

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('访客撰写位置', () => {
  it('重复句只按核实过的全文和偏移定位，不存正文或跨项目复用', () => {
    savePlace(source, text, offset)
    const place = loadPlace(source.projectId)!
    expect(place.offset).toBe(offset)
    expect(matchesPlace(place, source)).toBe(true)
    expect(JSON.stringify(localStorage)).not.toContain('同一句')
    expect(loadPlace('other')).toBeUndefined()
    expect(matchesPlace({ ...place, offset: text.indexOf('一句') }, source)).toBe(false)
  })

  it.each([
    { fileId: 'replacement' },
    { path: 'main.tex' },
    { projectId: 'different' },
    { baseContent: text.replace('末尾', '新句') },
    { baseContent: lines.join('\r\n') },
    { baseContent: '前文。\r\n同一句。\n同一句。\n末尾。' }, // 仅首处改为 CRLF 的混合换行
  ])('文件身份或原文有变化时拒绝恢复 %o', (change) => {
    savePlace(source, text, offset)
    expect(matchesPlace(loadPlace(source.projectId)!, { ...source, ...change })).toBe(false)
  })

  it('换行后只认与落盘正文一致的插入点，不把未写入的偏移套到旧正文', () => {
    const changed = text.slice(0, offset) + '\n' + text.slice(offset)
    savePlace(source, changed, offset + 1)
    const place = loadPlace(source.projectId)!
    expect(matchesPlace(place, source)).toBe(false)
    expect(matchesPlace(place, { ...source, baseContent: changed })).toBe(true)
    expect(place.offset).toBe(offset + 1)
  })

  it.each([-1, 1.5, 2, 4, 7])('不恢复越界、半个字符或换行中间的位置 %i', (invalid) => {
    const content = 'a😀\r\nb'
    savePlace(source, content, invalid)
    const place = loadPlace(source.projectId)
    expect(place && matchesPlace(place, { ...source, baseContent: content })).toBeFalsy()
  })

  it('记录损坏和无法读取均要求手选，首次使用才走新项目默认入口', () => {
    expect(loadPlace(source.projectId)).toBeUndefined()
    savePlace(source, text, offset)
    localStorage.setItem(localStorage.key(0)!, '{')
    expect(loadPlace(source.projectId)).toBeNull()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error() })
    expect(loadPlace(source.projectId)).toBeNull()
  })

  it('空间不足时尽量作废旧记录，不能让上一个文件重新抢占入口', () => {
    savePlace(source, text, offset)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
    savePlace({ ...source, path: '另一篇.tex', fileId: 'second' }, text, offset)
    expect(loadPlace(source.projectId)).toBeNull()
  })
})
