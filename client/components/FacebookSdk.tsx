import Script from "next/script";

/**
 * Loads the Facebook SDK, which defines `window.FB` some time later. Only the pages with a
 * Facebook sign-in button render it, so no other page downloads the SDK.
 */
export default function FacebookSdk() {
  return (
    <Script id="facebook-sdk" strategy="afterInteractive">
      {`
        window.fbAsyncInit = function() {
          FB.init({
            appId      : '${process.env.NEXT_PUBLIC_FACEBOOK_APP_ID}',
            cookie     : true,
            xfbml      : true,
            version    : 'v18.0'
          });

          FB.AppEvents.logPageView();
        };

        (function(d, s, id){
           var js, fjs = d.getElementsByTagName(s)[0];
           if (d.getElementById(id)) {return;}
           js = d.createElement(s); js.id = id;
           js.src = "https://connect.facebook.net/en_US/sdk.js";
           fjs.parentNode.insertBefore(js, fjs);
         }(document, 'script', 'facebook-jssdk'));
      `}
    </Script>
  );
}
