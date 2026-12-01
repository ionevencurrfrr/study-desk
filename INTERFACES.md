# Shared integration contract — do not change types without coordinating
Parent owns src/types.ts, configs, src/App.tsx, src/store.ts, src/styles.css and allintegration.
Study engine worker owns src/engine/** and their tests. Exports from src/engine/index.ts:
extractConcepts(document:StudyDocument):Concept[]
generateQuestions(concepts:Concept[],kind:QuizKind,count?:number):Question[]
checkAnswer(question:Question,answer:string):AnswerResult (matching answer JSON object mappinglefttoright)
updateProgress(previous:ConceptProgress|undefined,concept:Concept,correct:boolean,now:number,repeat:LearningProfile['repeat']):ConceptProgress
selectConcepts(concepts:Concept[],progress:Record<string,ConceptProgress>,limit:number,now:number):Concept[]
explainConcept(concept:Concept,profile:LearningProfile,action?:'simple'|'repeat'|'example'|'memorize'|'hint'|'confused'):TutorReply
answerFromSources(question:string,documents:StudyDocument[],profile:LearningProfile):TutorReply
buildBookChapters(document:StudyDocument):BookChapter[]
createCramPlan(concepts:Concept[],progress:Record<string,ConceptProgress>,remainingSeconds:number,now:number):{conceptId:string;seconds:number;reason:string}[]
getStudyStats(data:StudyData):{attempted:number;correct:number;accuracy:number;mastered:number;needsPractice:number;studySeconds:number}
Storage worker owns src/storage/** and tests; exports src/storage/index.ts:
createVault(passphrase:string,data:StudyData,icon?:string):Promise<{id:string;key:CryptoKey}>
listVaults():Promise<{id:string;icon:string;updatedAt:number}[]>
unlockVault(id:string,passphrase:string):Promise<{key:CryptoKey;data:StudyData}>
saveVault(id:string,key:CryptoKey,data:StudyData):Promise<void>
deleteVault(id:string):Promise<void>
exportVault(id:string):Promise<string> (encryptedJSON only)
importVault(json:string,passphrase:string):Promise<{id:string;key:CryptoKey;data:StudyData}>
clearAllVaults():Promise<void>
Engine/storage must notimportUI. Types in ../types.ts. Tests Vitest. No changespackage/configfiles.
Upload worker owns src/import/**, scripts/prepare-assets.mjs, public OCR/PDFassets and tests. Exports src/import/index.ts:
extractFiles(files:File[],onProgress?:(p:ExtractionProgress)=>void,signal?:AbortSignal):Promise<ExtractedFile[]>
extractPastedText(text:string,name?:string):ExtractedFile
Use bounded queues and abort; actual PDFtext/scannedOCR/imageOCR/DOCX/PPTX; no networksourceupload. Selfhost OCRcore/language/PDFworker with Vite base. No silenttruncation. Unsupportedlegacyexpliciterror. Parent ownsUI; returnwarnings toextractionreview. Sourcepage numbering actualPDF orPPTXslides; DOCXsection labels notfakepages.
