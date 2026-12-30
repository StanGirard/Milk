import { pivot } from "./src/pivot.js"
import { mediaLibrary } from "./src/media-library.js"
import { comparison, breakdown } from "./src/comparison.js"
import { dashboard } from "./src/dashboard.js"
import { recordForm } from "./src/record-form.js"
import { dataTable } from "./src/data-table.js"
import { kanban } from "./src/kanban.js"
import { agentChat } from "./src/agent-chat.js"
import { fileExplorer } from "./src/file-explorer.js"
import { brief } from "./src/brief.js"
import { triage } from "./src/triage.js"
import { connectionState } from "./src/connection-state.js"

const get = id => document.getElementById(id)

if (location.pathname.startsWith("/registry/")) {
  const logo = document.querySelector(".wordmark")
  logo.href = "/"
  logo.setAttribute("aria-label", "Revenir à Milk")
}

const rows = [
  { title: "Identité des musées", client: "Ville de Lille", days: 1 },
  { title: "Portail des médiathèques", client: "Métropole de Lyon", days: 2 },
  { title: "Cartographie des mobilités", client: "Rennes Métropole", days: 4 },
  { title: "Archives photographiques", client: "Ville de Nantes", days: 7 }
]
const review = get("review")
const board = get("board")
const urgent = get("urgent")
function show(useBoard) {
  review.setAttribute("aria-pressed", String(!useBoard))
  board.setAttribute("aria-pressed", String(useBoard))
  const render = useBoard ? triage : brief
  get("view").replaceChildren(render(rows, urgent.checked))
  get("name").textContent = "@milk/" + (useBoard ? "triage" : "brief")
  if (!get("demo-brief").hidden) sourceLinks(useBoard ? "triage" : "brief")
}
review.onclick = () => show(false)
board.onclick = () => show(true)
urgent.onchange = () => show(board.getAttribute("aria-pressed") === "true")
show(false)

const response = get("response")
get("connection").append(connectionState({
  label: "Suivi des dossiers",
  async onConnect() {
    const scenario = response.value
    await new Promise(resolve => setTimeout(resolve, 800))
    if (scenario === "error") throw new Error("Erreur simulée")
    if (scenario === "disconnected") return null
    return scenario === "empty" ? [] : rows
  }
}))

async function simulate() {
  const fail = get("failure").checked
  await new Promise(resolve => setTimeout(resolve, 600))
  if (fail) throw new Error("Erreur simulée")
}

const attendance = [4, 6, 9, 8, 11, 12, 14, 11, 18, 15, 20, 17, 18, 23]
get("demo-comparison").append(
  comparison({ label: "Inscriptions quotidiennes", points: attendance.slice(7).map((value, i) => ({
    label: 8 + i + " juin", value, previousLabel: 1 + i + " juin", previous: attendance[i],
  })) }),
  breakdown({ label: "Inscriptions par atelier", totalLabel: "Inscriptions", items: [
    { label: "Sérigraphie", value: 58 }, { label: "Céramique", value: 38 }, { label: "Gravure", value: 26 },
  ] }),
)

get("demo-dashboard").append(dashboard({
  label: "Activité des ateliers",
  metrics: { visits: "Visites", bookings: "Inscriptions", sessions: "Ateliers" },
  points: [
    46, 72, 57, 82, 98, 63, 41, 68, 76, 92, 65, 48, 69, 77, 99, 103,
    64, 78, 92, 55, 110, 89, 72, 105, 133, 82, 95, 120, 116, 152
  ].map((visits, i) => ({
    date: "2026-06-" + String(i + 1).padStart(2, "0"),
    values: { visits, bookings: Math.floor(visits / 4) + i % 5, sessions: 2 + i % 4 }
  }))
}))

get("demo-data-table").append(dataTable({
  label: "Projets", columns: { title: "Projet", client: "Client", days: "Jours restants" },
  pageSize: 4,
  async load() {
    await simulate()
    return [...rows,
      { title: "Carnet de quartier", client: "Ville de Lille", days: 15 },
      { title: "Parcours sonore", client: "Ville de Nantes", days: 3 }
    ]
  }
}))

get("demo-kanban").append(kanban({
  label: "Production",
  columns: { todo: "À faire", active: "En cours", done: "Terminé" },
  tasks: [
    { id: "1", title: "Choisir les affiches", detail: "Lou · Design", column: "todo" },
    { id: "2", title: "Traduire le guide", detail: "Camille · Édition", column: "todo" },
    { id: "3", title: "Valider la maquette", detail: "Sacha · Design", column: "active" },
    { id: "4", title: "Réserver la salle", detail: "Nour · Accueil", column: "done" }
  ],
  onMove: simulate
}))

get("demo-agent-chat").append(agentChat({
  label: "Guide des ateliers",
  messages: [{ role: "assistant", text: "Bonjour ! Demandez-moi les horaires ou l’adresse de l’atelier." }],
  async onSend(text) {
    await simulate()
    if (/adresse|où/i.test(text)) return "Rendez-vous au 12, passage des Encres, salle A."
    if (/horaire|quand|heure/i.test(text)) return "L’atelier ouvre le samedi de 9 h à 12 h."
    return "Cette démo locale connaît deux sujets : les horaires et l’adresse."
  }
}))

const contents = {
  plan: "Accueillir le public à 9 h. Préparer les encres avant l’ouverture.",
  notes: "Trois tables, douze places et un espace de lecture."
}
get("demo-file-explorer").prepend(fileExplorer({
  label: "Documents",
  entries: [
    { id: "workshops", name: "Ateliers", children: [{ id: "plan", name: "Programme.txt" }] },
    { id: "archive", name: "Archives", children: [] },
    { id: "notes", name: "Accueil.txt", detail: "Texte" }
  ],
  async onOpen(file) {
    get("opened").textContent = ""
    await simulate()
    get("opened").textContent = file.name + " — " + contents[file.id]
  }
}))

function renderPivot() {
  const days = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"]
  const series = [
    ["Céramique", [8, 6, 12, 4, 8, 14]], ["Sérigraphie", [7, 13, 9, 8, 10, 4]],
    ["Dessin", [6, 9, 12, 3, 5, 6]], ["Gravure", [2, 8, 7, 6, 4, 10]],
    ["Reliure", [3, 1, 2, 4, 7, 12]],
  ]
  const detail = document.createElement("output")
  const entries = series.flatMap(([row, values]) => values.flatMap((value, i) => [
    { row, value, column: days[i] }, { row, value: (value * 3 + i) % 8, column: days[i] },
  ]))
  get("demo-pivot").append(pivot({
    label: "Inscriptions par atelier", rowName: "Atelier", columnName: "Jour", entries,
    onSelect({ row, column }) {
      const [am, pm] = entries.filter(entry => entry.row === row && entry.column === column)
      detail.textContent = row + " · " + column + " — Matin " + am.value + " · Après-midi " + pm.value
    }
  }), detail)
}

// Six prints drawn locally. The gallery never sends visitors’ files anywhere.
function renderMedia() {
  const files = []
  const images = new Map()
  function remember(name, type, size, data) {
    const file = { id: crypto.randomUUID(), name, size, type, createdAt: new Date().toISOString() }
    files.unshift(file)
    images.set(file.id, data)
    return file
  }
  const colors = [
    ["#ffe1cf", "#a52b23", "#ff8c43"], ["#d9ece2", "#124741", "#76c69d"],
    ["#f3d9eb", "#812961", "#f89484"], ["#ffe289", "#283571", "#fe704d"],
    ["#e1e7ff", "#39319f", "#85aff2"], ["#cddcf8", "#1645c5", "#fffaee"],
  ]
  const titles = ["Dunes", "Verger", "Rivière", "Éclipse", "Marée", "Alpages"]
  for (const [i, [sky, ink, sun]] of colors.entries()) {
    const canvas = document.createElement("canvas")
    canvas.width = 600
    canvas.height = 380
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = sun
    ctx.beginPath()
    ctx.arc(180 + (i * 3 % 5) * 62, 150, 100, 0, 2 * Math.PI)
    ctx.fill()
    ctx.lineWidth = 12
    ctx.strokeStyle = ink
    for (let r = 0; r < 15; r++) {
      ctx.beginPath()
      for (let x = -6; x < canvas.width + 6; x++) {
        const y = 206 + r * 21 - 52 * Math.cos(x * (.008 + i * .0009) + r * .19 + i)
        ctx.lineTo(x, y)
      }
      ctx.stroke()
    }
    const data = canvas.toDataURL("image/png")
    remember(titles[i] + ".png", "image/png", atob(data.split(",")[1]).length, data)
  }
  const storage = {
    async list({ before, limit }) {
      if (get("failure").checked) throw new Error("Indisponible")
      const start = files.findIndex(file => file.id === before) + 1
      return files.slice(start, start + limit)
    },
    async upload(file) {
      await simulate()
      if (files.length >= 24) throw Object.assign(new Error(), { code: "STORAGE_FULL" })
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = reject
        reader.readAsDataURL(file)
      })
      return remember(file.name, file.type, file.size, data)
    },
    async image(id) { return images.get(id) },
    async remove(id) {
      await simulate()
      files.splice(files.findIndex(file => file.id === id), 1)
      images.delete(id)
      selected.textContent = ""
    }
  }
  const selected = document.createElement("output")
  get("demo-media-library").append(mediaLibrary({
    label: "Tirages de l’atelier", storage, allowDelete: true,
    onSelect(file) { selected.textContent = "Sélection · " + file.name }
  }), selected)
}

const cli = "npx shadcn@4.24.1"
get("setup").textContent = cli + " registry add '@milk=" + location.origin + "/r/{name}.json'"
const copyStatus = get("copy-status")
for (const row of document.querySelectorAll(".command")) {
  const code = row.querySelector("code")
  row.querySelector("button").onclick = async () => {
    const command = code.textContent
    copyStatus.textContent = ""
    try {
      await navigator.clipboard.writeText(command)
      if (code.textContent === command) copyStatus.textContent = "Commande copiée."
    } catch {
      if (code.textContent !== command) return
      window.getSelection().selectAllChildren(code)
      copyStatus.textContent = "Copie automatique indisponible. Copiez le texte sélectionné."
    }
  }
}
document.querySelector(".install details").ontoggle = () => { copyStatus.textContent = "" }

function sourceLinks(name) {
  const command = cli + " add @milk/" + name
  if (get("install").textContent !== command) copyStatus.textContent = ""
  get("install").textContent = command
  get("module").href = "./src/" + name + ".js"
  get("styles").href = "./src/" + name + ".css"
}

const preview = get("demo-record-form")
const form = recordForm({
  columns: { titre: "text", places: "number", ouvert: "boolean", notes: "text" },
  row: { titre: "Gravure sur bois", places: 8, ouvert: true },
  labels: { titre: "Atelier", places: "Places", ouvert: "Inscriptions ouvertes", notes: "Consignes" },
  required: ["titre"], multiline: ["notes"]
})
preview.prepend(form)
preview.querySelector("button").onclick = () => {
  const values = form.changes()
  preview.querySelector("output").textContent = values === null ? "Une valeur est à corriger."
    : Object.keys(values).length ? JSON.stringify(values) : "Aucune modification."
}

const hints = {
  "record-form": "Modifiez un champ pour voir les seules valeurs à enregistrer. L’essai reste dans votre navigateur.",
  pivot: "Comparez ateliers et jours, puis ouvrez une case pour voir les deux séances.",
  "media-library": "Ajoutez une image et choisissez un tirage. Les fichiers restent dans cet onglet jusqu’au rechargement.",
  comparison: "Suivez les inscriptions sur deux semaines avec le doigt, la souris ou les flèches du clavier.",
  dashboard: "Choisissez un indicateur et une période pour explorer l’activité des ateliers.",
  "data-table": "Filtrez et triez les six projets chargés. Pour rechercher dans toute une table Milk, utilisez milk-table.",
  kanban: "Changez le statut d’une carte pour la déplacer dans une autre colonne.",
  "agent-chat": "Posez une question au guide. Les réponses sont préécrites et restent locales.",
  "file-explorer": "Parcourez un dossier ou ouvrez un fichier pour lire son contenu.",
  "connection-state": "Choisissez la réponse de la source avant de lancer la connexion.",
  brief: "Comparez deux présentations des mêmes échéances sans perdre votre filtre."
}
function navigate() {
  const hash = location.hash.slice(1)
  const name = Object.hasOwn(hints, hash) ? hash : "dashboard"
  for (const link of document.querySelectorAll(".menu a")) {
    const current = link.hash === "#" + name
    get("demo-" + link.hash.slice(1)).hidden = !current
    if (current) {
      link.setAttribute("aria-current", "page")
      get("heading").textContent = link.textContent
    } else link.removeAttribute("aria-current")
  }
  get("hint").textContent = hints[name]
  get("simulate").hidden = ["dashboard", "comparison", "pivot", "connection-state", "brief", "record-form"].includes(name)
  get("failure").checked = false
  if (name === "pivot" && !get("demo-pivot").childElementCount) renderPivot()
  if (name === "media-library" && !get("demo-media-library").childElementCount) renderMedia()
  sourceLinks(name === "brief" && board.getAttribute("aria-pressed") === "true" ? "triage" : name)
  window.scrollTo(0, 0)
}
window.addEventListener("hashchange", navigate)
navigate()
