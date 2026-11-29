# What the layout's meta tags say about a page when its link is shared.
module OpenGraphCards
  private

  # The landing page's static site card. page_title stays exactly "Thinkroom"
  # so the browser tab title is unchanged; copy comes from SiteOgImage so the
  # meta tags can't drift from the rendered card.
  def site_open_graph
    {
      title: "Thinkroom",
      page_title: "Thinkroom",
      description: "#{SiteOgImage::TAGLINE} #{SiteOgImage::BYLINE}",
      url: root_url,
      type: "website",
      image_url: site_og_image_url(v: SiteOgImage.url_version),
      image_alt: "Thinkroom — #{SiteOgImage::TAGLINE.downcase}"
    }
  end

  def document_open_graph(document, preview)
    {
      title: preview.title,
      page_title: preview.page_title,
      description: preview.description,
      url: document_page_url(document.slug),
      image_url: document_og_image_url(
        document.slug,
        v: DocumentOgImage.url_version(document)
      ),
      image_alt: "Thinkroom shared document preview for “#{preview.title}”."
    }
  end
end
