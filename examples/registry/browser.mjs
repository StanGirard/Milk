// Run against the built gallery served over loopback. No browser dependency in the gallery.
import assert from "node:assert/strict"
import { join } from "node:path"
import { chromium } from "playwright"

const url = "http://127.0.0.1:8086/registry/"
const browser = await chromium.launch()
try {
  for (const width of [1280, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, isMobile: width < 500, hasTouch: width < 500 })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    page.on("request", request => {
      if (!request.url().startsWith(url)) errors.push(request.url())
    })
    const find = selector => page.locator(selector)
    const wait = (selector, text) => find(selector).filter({ hasText: text }).first().waitFor()
    const fail = value => find("#failure").setChecked(value)
    const install = name => "npx shadcn@4.24.1 add @milk/" + name
    async function copy(id, expected) {
      assert.equal(await find("#" + id).textContent(), expected)
      await find("#" + id + " + button").click()
      await wait("#copy-status", "Commande copiée.")
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected)
    }

    async function show(name) {
      const link = find('.menu a[href="#' + name + '"]')
      if (width < 500) await link.tap()
      else await link.click()
      await find("#demo-" + name).waitFor()
      assert.equal(await find("#install").textContent(), install(name))
      assert.equal(await find("#copy-status").textContent(), "")
      if (name === "data-table") await find("tbody tr").first().waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      if (process.argv[2]) {
        await page.screenshot({ path: join(process.argv[2], width + "-" + name + ".png"), fullPage: true })
      }
    }

    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    await page.goto(url + "?demo=1#dashboard")
    await show("dashboard")
    await copy("install", install("dashboard"))
    await find("summary").click()
    const setup = "npx shadcn@4.24.1 registry add '@milk=" + new URL(url).origin + "/r/{name}.json'"
    await copy("setup", setup)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (process.argv[2]) {
      await page.screenshot({ path: join(process.argv[2], width + "-setup.png"), fullPage: true })
    }
    await find("summary").click()
    assert.equal(await find("figure button").count(), 14)
    assert.ok(await find("figure [aria-current]").evaluate(node =>
      node.getBoundingClientRect().right <= node.parentElement.getBoundingClientRect().right))
    await find(".milk-dashboard select").selectOption("7")
    await find(".milk-dashboard button").filter({ hasText: "Ateliers" }).click()
    assert.equal(await find("figure button").count(), 7)
    await find("figure button").first().focus()
    await wait("figure output", "2026-06-24 · Ateliers · 5")
    await find(".milk-dashboard select").selectOption("30")
    assert.equal(await find("figure button").count(), 30)

    await show("comparison")
    await copy("install", install("comparison"))
    const plot = find("#demo-comparison [role=slider]")
    await plot.press("Home")
    assert.equal(await plot.getAttribute("aria-valuetext"), "8 juin · 11, 1 juin · 4")
    await plot.press("End")
    assert.equal(await plot.getAttribute("aria-valuenow"), "7")
    assert.equal(await find(".mc-slices li").count(), 3)
    await show("data-table")
    await find(".milk-table input").fill("Nantes")
    assert.equal(await find("tbody tr").count(), 2)
    await find(".milk-table input").fill("")
    await find("th button").last().click()
    assert.equal(await find("th").last().getAttribute("aria-sort"), "ascending")
    await find("th button").last().click()
    assert.equal(await find("tbody tr").first().locator("td").last().textContent(), "15")
    await page.getByText("Suivant", { exact: true }).click()
    await wait(".milk-table [role=status]", "5–6 sur 6")
    await find(".milk-table input").fill("lille")
    await wait(".milk-table [role=status]", "1–2 sur 2")
    await find(".milk-table input").fill("absent")
    await wait(".milk-table [role=status]", "Aucun résultat")
    await find(".milk-table input").fill("")
    await fail(true)
    await page.getByText("Actualiser", { exact: true }).click()
    await wait(".milk-table [role=status]", "Chargement…")
    assert.equal(await find("tbody tr").count(), 0)
    await wait(".milk-table [role=status]", "impossible")
    await fail(false)
    await page.getByText("Réessayer", { exact: true }).click()
    await find("tbody tr").first().waitFor()

    await show("kanban")
    const card = page.getByLabel("Déplacer · Choisir les affiches")
    await fail(true)
    await card.selectOption("done")
    await wait(".milk-kanban [role=status]", "impossible")
    assert.equal(await card.inputValue(), "todo")
    await fail(false)
    await card.press("ArrowDown")
    await wait(".milk-kanban [role=status]", "→ En cours")
    assert.equal(await card.inputValue(), "active")
    assert.equal(await card.evaluate(node => document.activeElement === node), true)
    await wait(".milk-kanban section:nth-child(2)", "Choisir les affiches")

    await show("agent-chat")
    await fail(true)
    const text = "<img src=x> horaires"
    await find("textarea").fill(text)
    await find(".milk-chat button").click()
    await wait(".milk-chat [role=status]", "impossible")
    assert.equal(await find("textarea").inputValue(), text)
    await fail(false)
    await find(".milk-chat button").click()
    await find(".milk-chat button").click()
    await wait("[role=log]", "samedi")
    assert.equal(await find("[data-role=user]").count(), 1)
    assert.equal(await find("[role=log] img").count(), 0)

    await show("file-explorer")
    const file = name => find(".milk-files button").filter({ hasText: name }).click()
    await file("Archives")
    await wait(".milk-files p", "Dossier vide")
    await file("Documents")
    await find(".milk-files input").fill("atelier")
    assert.equal(await find(".milk-files li").count(), 1)
    await file("Ateliers")
    await fail(true)
    await file("Programme")
    await wait(".milk-files p", "impossible")
    await fail(false)
    await file("Programme")
    await wait("#opened", "Accueillir")

    await show("connection-state")
    for (const scenario of ["error", "empty", "success", "disconnected"]) {
      await find("#response").selectOption(scenario)
      await find("#connection button").click()
      await find('#connection [data-state="' + (scenario === "success" ? "connected" : scenario) + '"]').waitFor()
    }
    await show("brief")
    await find("#urgent").check()
    assert.equal(await find("#view li").count(), 2)
    await copy("install", install("brief"))
    await find("#board").click()
    await copy("install", install("triage"))
    assert.equal(await find("#view article").count(), 2)
    await find("#review").click()
    assert.equal(await find("#install").textContent(), install("brief"))
    await page.context().clearPermissions()
    await page.context().grantPermissions([])
    await find("#install + button").click()
    await wait("#copy-status", "Copiez le texte sélectionné")
    assert.equal(await page.evaluate(() => window.getSelection().toString()), install("brief"))
    assert.deepEqual(errors, [])
    console.log(width, "gallery checks passed")
    await page.close()
  }
} finally {
  await browser.close()
}
