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
    async function show(name) {
      const link = find('.menu a[href="#' + name + '"]')
      if (width < 500) await link.tap()
      else await link.click()
      await find("#demo-" + name).waitFor()
      if (name === "data-table") await find("tbody tr").first().waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      if (process.argv[2]) {
        await page.screenshot({ path: join(process.argv[2], width + "-" + name + ".png"), fullPage: true })
      }
    }

    await page.goto(url)
    await show("dashboard")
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
    await find("#board").click()
    assert.equal(await find("#view article").count(), 2)
    assert.deepEqual(errors, [])
    console.log(width, "gallery checks passed")
    await page.close()
  }
} finally {
  await browser.close()
}
