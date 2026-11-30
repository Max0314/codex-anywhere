import Foundation
import Security

guard CommandLine.arguments.count == 3 else { exit(2) }
let action = CommandLine.arguments[1]
let account = CommandLine.arguments[2]
guard ["device", "claude"].contains(account) else { exit(2) }
let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "cn.fribench.connector", kSecAttrAccount as String: account]
var status: OSStatus
switch action {
case "get":
    var read = query
    read[kSecReturnData as String] = true
    var result: CFTypeRef?
    status = SecItemCopyMatching(read as CFDictionary, &result)
    if status == errSecSuccess, let data = result as? Data { FileHandle.standardOutput.write(data) }
case "put":
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard !data.isEmpty else { exit(2) }
    status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        status = SecItemAdd(add as CFDictionary, nil)
    }
case "clear": status = SecItemDelete(query as CFDictionary)
default: exit(2)
}
exit(status == errSecSuccess || (action != "put" && status == errSecItemNotFound) ? 0 : 1)
