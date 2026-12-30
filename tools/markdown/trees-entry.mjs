// The folder trees in Files and Git changes: @pierre/trees, colored by the app's theme.
import {FileTree} from '@pierre/trees';

const STYLE = {
  'bg': 'transparent', 'fg': 'var(--ink)', 'fg-muted': 'var(--dim)', 'bg-muted': 'var(--pressed)', 'accent': 'var(--accent)',
  'selected-bg': 'var(--tint)', 'selected-fg': 'var(--ink)', 'border-color': 'var(--line)', 'search-bg': 'var(--panel)', 'search-fg': 'var(--ink)',
  'font-family': 'Geist, system-ui, sans-serif', 'font-size': '.9375rem', 'padding-inline': '0px',
  'git-added-color': 'var(--gh-open)', 'git-untracked-color': 'var(--gh-open)', 'git-deleted-color': 'var(--gh-closed)',
  'git-modified-color': 'var(--accent)', 'git-renamed-color': 'var(--accent)'
};
// `status` is Git's {path, status} list, and `notes` a word to put beside some paths.
export function show({parent, paths, status, notes, expanded, open = 'closed', onOpen, onExpand}) {
  const tree = new FileTree({
    paths, gitStatus: status, search: true, fileTreeSearchMode: 'hide-non-matches', searchBlurBehavior: 'keep',
    flattenEmptyDirectories: true, initialExpansion: open, initialExpandedPaths: expanded, itemHeight: 40,
    renderRowDecoration: ({item}) => notes?.[item.path] ? {text: notes[item.path]} : null,
    onSelectionChange: ([path]) => {if (path && !tree.getItem(path)?.isDirectory()) onOpen(path);}
  });
  tree.render({containerWrapper: parent});
  const host = tree.getFileTreeContainer();
  for (const [name, value] of Object.entries(STYLE)) host.style.setProperty(`--trees-${name}-override`, value);
  return {destroy: () => tree.cleanUp()};
}
