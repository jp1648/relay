import Foundation
import FoundationModels

private struct Request: Decodable {
    let instructions: String
    let prompt: String
    let fields: [String: String]
    let required: Set<String>
}

@main
struct AppleRunner {
    static func main() async {
        guard case .available = SystemLanguageModel.default.availability else { exit(2) }
        do {
            let data = FileHandle.standardInput.readDataToEndOfFile()
            let request = try JSONDecoder().decode(Request.self, from: data)
            let properties = request.fields.sorted(by: { $0.key < $1.key }).map { name, kind in
                let field: DynamicGenerationSchema
                switch kind {
                case "boolean": field = .init(type: Bool.self)
                case "number": field = .init(type: Double.self)
                case "string": field = .init(type: String.self)
                case "array": field = .init(arrayOf: .init(type: String.self), maximumElements: 16)
                default: exit(3)
                }
                return DynamicGenerationSchema.Property(
                    name: name, schema: field, isOptional: !request.required.contains(name)
                )
            }
            let root = DynamicGenerationSchema(name: "Result", properties: properties)
            let schema = try GenerationSchema(root: root, dependencies: [])
            let session = LanguageModelSession(instructions: request.instructions)
            let result = try await session.respond(
                to: request.prompt, schema: schema,
                options: GenerationOptions(sampling: .greedy, maximumResponseTokens: 512)
            )
            print(result.content.jsonString)
        } catch LanguageModelSession.GenerationError.exceededContextWindowSize {
            exit(4)
        } catch {
            exit(1)
        }
    }
}
