import { ArrangementView } from '@daw/timeline-editor'
import { FragmentBrowser } from '../panels/FragmentBrowser'
import { InspectorPanel } from '../panels/InspectorPanel'
import { openFragmentEntryWindow } from '../utils/openFragmentEntryWindow'

export function WorkspaceLayout() {
  return (
    <div className="workspace">
      <aside className="panel-left">
        <div className="panel-header">Fragments</div>
        <FragmentBrowser />
      </aside>

      <main className="panel-center">
        <div className="panel-header">Arrangement</div>
        <div className="editor-container">
          <ArrangementView onOpenFragmentEntry={openFragmentEntryWindow} />
        </div>
      </main>

      <aside className="panel-right">
        <div className="panel-header">Inspector</div>
        <InspectorPanel />
      </aside>
    </div>
  )
}
