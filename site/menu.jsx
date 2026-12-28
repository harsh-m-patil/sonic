import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './app/preview.jsx'

const mac = /Mac|iPhone|iPad/.test(navigator.platform)

// Opens with ⌘K or Ctrl K. It has no open animation: keyboard actions should feel instant.
export default function Menu({ items }) {
  const dialog = useRef(null)
  const [query, setQuery] = useState(''), [at, setAt] = useState(0), [said, setSaid] = useState('')
  const found = items.filter(([name, kind]) => `${name} ${kind}`.toLowerCase().includes(query.trim().toLowerCase()))
  const open = () => { setQuery(''); setAt(0); setSaid(''); dialog.current.showModal() }
  useEffect(() => {
    const key = e => {
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      if (dialog.current.open) dialog.current.close(); else open()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  const run = async item => {
    if (!item) return
    const [, , to] = item
    if (typeof to === 'string') { dialog.current.close(); location.href = to; return }
    try { await to(); setSaid('Copied') } catch { setSaid('Your browser blocked copying') }
    setTimeout(() => dialog.current?.close(), 900)
  }
  const keys = e => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (move && found.length) { e.preventDefault(); setAt((at + move + found.length) % found.length) }
    if (e.key === 'Enter') { e.preventDefault(); run(found[at]) }
  }
  return <>
    <button className="hint" onClick={open} aria-label="Open command menu"><kbd>{mac ? '⌘' : 'Ctrl'}</kbd><kbd>K</kbd></button>
    <dialog ref={dialog} className="menu" aria-label="Command menu" onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div>
        <label><Icon name="search" /><input autoFocus value={query} placeholder="Search this page…" role="combobox" aria-label="Search" aria-expanded="true" aria-controls="menu-list" aria-activedescendant={found[at] ? `menu-${at}` : undefined} autoComplete="off" spellCheck="false" onChange={e => { setQuery(e.target.value); setAt(0) }} onKeyDown={keys} /></label>
        <ul id="menu-list" role="listbox" aria-label="Results">{found.map((item, i) => <li key={item[0]} id={`menu-${i}`} role="option" aria-selected={i === at} onPointerMove={() => setAt(i)} onClick={() => run(item)}>{item[0]}<span>{item[1] === 'Action' && said || item[1]}</span></li>)}</ul>
        {!found.length && <p>No matches.</p>}
        <span className="sr" aria-live="polite">{said}</span>
      </div>
    </dialog>
  </>
}
