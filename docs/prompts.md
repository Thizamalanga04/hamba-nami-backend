# Your prompts, rewritten

You don't need to copy these. Type a rough sentence after `/brief`, `/fix`, `/change` or `/polish` and Claude fills in the rest.
The point of each rewrite: the full problem, what it is judged on, and a way to check.

## Car learning site (your first prompt was followed by "better design", "verify the specs", "look exactly like")
> Build a car learning website for two readers: someone who knows nothing about cars and a mechanical engineer.
> Search by brand and model, see that model in 3D, pull it apart, tap a part to learn it. Colours and feel: [attach screenshot].
> Cars that must look right: VW Golf, Polo GTI, Toyota Hilux GD-6, BMW 3 Series, Hyundai Creta 2017 [attach a side and front photo of each].
> Judged on: each shape recognisable next to its photo; every spec matched to a published source; works on a phone.
> Check it yourself with screenshots beside my photos and a list of sources. Don't ask me questions; list what is still weak.

## Deploy stuck (instead of one fix release after another)
> The live site shows an older version than GitHub. Get the newest version live. Start from the Cloudflare build log
> [paste or screenshot it]. Done means `scripts/check_live.sh` prints LIVE OK. Don't release again until you know the cause.

## A new app feature
> /brief A rider at night doesn't know which side of the road to stand on. Make the app show it.

## Website for a local business
> /brief One-page site for [business] in [town]. Visitors must be able to call or WhatsApp in one tap and see services and area.
> Use only facts from the attached [logo, photos, price list]; invent no reviews, numbers or claims. Phone first.
