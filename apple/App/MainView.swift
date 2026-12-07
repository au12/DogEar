import SwiftUI
import DogEarKit

/// Notebooks, the notes in one, and the open note: three columns on a Mac or an iPad, one at a
/// time on a phone.
struct MainView: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @State private var columns: NavigationSplitViewVisibility = .all
    @State private var newNotebookName = ""

    var body: some View {
        @Bindable var nav = nav
        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $nav.compactColumn) {
            SidebarView()
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 360)
        } content: {
            Group {
                if nav.list == .trash { TrashListView() } else { NoteListView() }
            }
            .navigationSplitViewColumnWidth(min: 270, ideal: 330, max: 460)
        } detail: {
            Group {
                if nav.list == .trash {
                    TrashDetailView()
                } else if let id = nav.note, repo.notes[id] != nil {
                    NoteView(id: id).id(id)
                } else if nav.note != nil {
                    EmptyState(title: "This note isn't here", message: "It may have been moved to the trash, or it's in a notebook that isn't shared with you any more.", action: ("Back to your notes", { nav.note = nil }))
                } else {
                    EmptyState(title: "Pick a note, or start a new one", message: "Everything you write is saved as a Markdown file on your server, and kept on this \(AppInfo.platformName) so it works offline.")
                }
            }
            .background(Color.paper)
        }
        .onChange(of: nav.note) { _, id in
            if id != nil { nav.compactColumn = .detail }
        }
        // A page for the first note, started while the list is still being looked at.
        .task { EditorPool.warm(api: repo.api) }
        .onChange(of: nav.trashItem) { _, id in
            if id != nil { nav.compactColumn = .detail }
        }
        #if os(iOS)
        .sheet(isPresented: $nav.showSettings) { SettingsSheet() }
        #endif
        .sheet(isPresented: $nav.showAdmin) { AdminView(inSheet: true) }
        .alert("New notebook", isPresented: Binding(get: { nav.askNewNotebook != nil }, set: { if !$0 { nav.askNewNotebook = nil } })) {
            TextField("Name", text: $newNotebookName)
            Button("Create") {
                let parent = nav.askNewNotebook
                nav.askNewNotebook = nil
                if let id = repo.createFolder(in: parent, name: newNotebookName) { nav.show(.folder(id)) }
                newNotebookName = ""
            }
            Button("Cancel", role: .cancel) { newNotebookName = "" }
        } message: {
            Text("Notebooks are folders on your server; they can hold notes and other notebooks.")
        }
    }
}
