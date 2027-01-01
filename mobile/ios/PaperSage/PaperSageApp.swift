import SwiftUI
import UIKit

@main
struct PaperSageApp: App {
    private let store = DraftStore()

    var body: some Scene {
        WindowGroup {
            LibraryView(store: store)
                .tint(.sage)
        }
    }
}

extension Color {
    static let sage = Color(uiColor: UIColor { traits in
        if traits.userInterfaceStyle == .dark {
            return UIColor(red: 0.70, green: 0.72, blue: 1, alpha: 1)
        }
        return UIColor(red: 0.29, green: 0.30, blue: 0.78, alpha: 1)
    })
}
